import { MongoClient, type ClientSession, type Db, type Document } from "mongodb";
import { randomUUID } from "node:crypto";
import { assertField, assertName, assertPath, BatchError, DuplicateKeyError, indexName, indexPrefix, storable, type BatchOp, type Change, type Collection, type DataStore, type Doc, type Filter, type FindOptions, type IndexSpec, type Operators } from "@openshop/db";

/** Our filters are a subset of MongoDB's. `id` is stored as `_id`. */
function toMongoFilter(filter: Filter = {}): Document {
  const out: Document = {};
  for (const [field, cond] of Object.entries(filter)) {
    assertPath(field);
    // For MongoDB a missing field is "not x" too; here it counts as null, like in SQL.
    const { $ne, ...rest } = (cond !== null && typeof cond === "object" ? cond : { $eq: cond }) as Operators;
    out[field === "id" ? "_id" : field] = $ne === undefined ? rest : { ...rest, $nin: [$ne, null] };
  }
  return out;
}
/** What JSON makes of it, as in the other databases: no undefined, dates as text. */
const plain = <D>(d: D): D => JSON.parse(storable(JSON.stringify(d))) as D;

/** Null when it is another error. */
function duplicate(e: unknown, id: string): DuplicateKeyError | null {
  const err = e as { code?: number; keyPattern?: Document };
  return err?.code === 11000 ? new DuplicateKeyError(id, !err.keyPattern || "_id" in err.keyPattern) : null;
}

class MongoCollection<T extends Doc> implements Collection<T> {
  private col;
  private o: { session?: ClientSession };
  constructor(db: Db, name: string, session?: ClientSession) { this.col = db.collection<Document>(name); this.o = session ? { session } : {}; }
  private async change(id: string, filter: Document, update: Document) {
    try { return await this.col.findOneAndUpdate(filter, update, { ...this.o, returnDocument: "after" }); } catch (e) { throw duplicate(e, id) ?? e; }
  }
  /** Puts a document back exactly as it was (undoing a batch on a server without transactions). */
  async restore(id: string, before: T | null) {
    if (!before) { await this.col.deleteOne({ _id: id as never }); return; }
    const { id: _id, ...rest } = before;
    await this.col.replaceOne({ _id: id as never }, rest, { upsert: true });
  }
  private out(d: Document): T {
    const { _id, ...rest } = d;
    return { ...rest, id: String(_id) } as T;
  }
  async insert(doc: Omit<T, "id"> & { id?: string }): Promise<T> {
    const { id, ...rest } = doc as Record<string, unknown>;
    const _id = (id as string | undefined) ?? randomUUID();
    try { await this.col.insertOne({ _id: _id as never, ...plain(rest) }, this.o); }
    catch (e) { throw duplicate(e, _id) ?? e; }
    return { ...rest, id: _id } as T;
  }
  async get(id: string): Promise<T | null> {
    const d = await this.col.findOne({ _id: id as never }, this.o);
    return d ? this.out(d) : null;
  }
  async find(filter?: Filter, opts: FindOptions = {}): Promise<T[]> {
    // For MongoDB, a limit of 0 is no limit.
    if (opts.limit === 0) return [];
    let c = this.col.find(toMongoFilter(filter));
    if (opts.sort) {
      Object.keys(opts.sort).forEach(assertPath);
      c = c.sort(Object.fromEntries(Object.entries(opts.sort).map(([f, d]) => [f === "id" ? "_id" : f, d])));
    }
    if (opts.skip) c = c.skip(opts.skip);
    if (opts.limit != null) c = c.limit(opts.limit);
    return (await c.toArray()).map((d) => this.out(d));
  }
  async count(filter?: Filter): Promise<number> {
    return this.col.countDocuments(toMongoFilter(filter));
  }
  /** $set per top-level field (nested objects are replaced); `undefined` removes the field, as in the SQLite adapter. */
  async update(id: string, patch: Partial<Omit<T, "id">>): Promise<T | null> {
    const $set: Document = {}, $unset: Document = {};
    for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
      if (k === "id") continue;
      assertField(k);
      if (v === undefined) $unset[k] = ""; else $set[k] = plain(v);
    }
    const update: Document = {};
    if (Object.keys($set).length) update.$set = $set;
    if (Object.keys($unset).length) update.$unset = $unset;
    if (!Object.keys(update).length) return this.get(id);
    const d = await this.change(id, { _id: id as never }, update);
    return d ? this.out(d) : null;
  }
  async delete(id: string): Promise<boolean> {
    return (await this.col.deleteOne({ _id: id as never }, this.o)).deletedCount > 0;
  }
  async deleteWhere(filter: Filter): Promise<number> {
    if (!Object.keys(filter).length) throw new Error("deleteWhere needs a filter");
    return (await this.col.deleteMany(toMongoFilter(filter))).deletedCount;
  }
  /** findOneAndUpdate with the guard in the filter: atomic on the server. */
  async updateWhere(id: string, where: Filter, change: Change<T>): Promise<T | null> {
    const $set: Document = {}, $inc: Document = {};
    for (const [k, v] of Object.entries(change.set ?? {})) { assertField(k); $set[k] = plain(v ?? null); }
    for (const [k, v] of Object.entries(change.inc ?? {})) {
      assertField(k);
      if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`Invalid increment for ${k}`);
      $inc[k] = v;
    }
    const filter = { ...toMongoFilter(where), _id: id as never };
    const update: Document = {};
    if (Object.keys($set).length) update.$set = $set;
    if (Object.keys($inc).length) update.$inc = $inc;
    if (!Object.keys(update).length) { const d = await this.col.findOne(filter, this.o); return d ? this.out(d) : null; }
    const d = await this.change(id, filter, update);
    return d ? this.out(d) : null;
  }
}

export class MongoDataStore implements DataStore {
  private client: MongoClient;
  private db: Db;
  private transactions?: Promise<boolean>;
  /** Connects when it is first used. */
  constructor(url: string, dbName = "openshop") {
    this.client = new MongoClient(url, { appName: "openshop", serverSelectionTimeoutMS: 10_000 });
    this.db = this.client.db(dbName);
  }
  collection<T extends Doc = Doc>(name: string): Collection<T> {
    assertName(name);
    return new MongoCollection<T>(this.db, name);
  }
  /** Transactions need a replica set (or a sharded cluster). A single server refuses them. */
  private hasTransactions(): Promise<boolean> {
    return (this.transactions ??= (async () => {
      // Servers from before 4.4 only know the older name.
      const h = await this.db.command({ hello: 1 }).catch(() => this.db.command({ isMaster: 1 }));
      const yes = !!h.setName || h.msg === "isdbgrid";
      if (!yes) console.warn("MongoDB isn't a replica set, so it has no transactions: a server crash in the middle of a change can leave it half done. See docs/backoffice-hosting.md.");
      return yes;
    })().catch((e) => { this.transactions = undefined; throw e; }));
  }
  async batch(ops: BatchOp[]): Promise<(Doc | null)[]> {
    for (const o of ops) assertName(o.collection);
    const run = async (session?: ClientSession, undo?: (() => Promise<void>)[]) => {
      const out: (Doc | null)[] = [];
      for (const [i, o] of ops.entries()) {
        const c = new MongoCollection<Doc>(this.db, o.collection, session);
        const id = o.op === "insert" ? (o.doc.id ?? randomUUID()) : o.id;
        const before = undo && o.op !== "insert" ? await c.get(id) : null;
        const d = o.op === "insert" ? await c.insert({ ...o.doc, id } as Doc) : o.op === "delete" ? (await c.delete(id), null) : o.op === "update" ? await c.update(id, o.patch) : await c.updateWhere(id, o.where, o.change);
        if (!d && o.op !== "delete") throw new BatchError(i);
        undo?.push(() => c.restore(id, before));
        out.push(d);
      }
      return out;
    };
    if (await this.hasTransactions()) {
      const session = this.client.startSession();
      try { return await session.withTransaction(() => run(session)); } finally { await session.endSession(); }
    }
    const undo: (() => Promise<void>)[] = [];
    try { return await run(undefined, undo); }
    catch (e) { for (const u of undo.reverse()) await u().catch((err) => console.error("undoing a batch failed", err)); throw e; }
  }
  async setIndexes(collection: string, group: string, specs: IndexSpec[]): Promise<void> {
    assertName(collection); assertName(group);
    const col = this.db.collection(collection);
    const want = new Map<string, { keys: Record<string, 1>; unique?: boolean; partial?: Document }>();
    for (const s of specs) {
      s.fields.forEach(assertPath);
      const keys = Object.fromEntries(s.fields.map((f) => [f === "id" ? "_id" : f, 1 as const]));
      // Documents without a value don't count for uniqueness. MongoDB can't use such a partial index for ordinary lookups,
      // so a plain one goes with it. That ends with _id, because no two indexes may have exactly the same fields.
      if (s.unique) want.set(`${indexName(collection, group, s)}_u`, { keys, unique: true, partial: Object.fromEntries(s.fields.map((f) => [f, { $type: ["string", "number", "bool"] }])) });
      want.set(indexName(collection, group, { fields: s.fields }), { keys: { ...keys, _id: 1 } });
    }
    const have = ((await col.indexes().catch((e) => { if ((e as { code?: number }).code === 26) return []; throw e; })) as { name?: string }[]).map((i) => i.name ?? "").filter((n) => n.startsWith(indexPrefix(collection, group)));
    for (const [name, i] of want) if (!have.includes(name)) {
      try { await col.createIndex(i.keys, { name, ...(i.unique ? { unique: true, partialFilterExpression: i.partial } : {}) }); }
      catch (e) {
        // 85: another group has the same index, and MongoDB keeps only one. It serves both.
        if ((e as { code?: number }).code !== 85) throw duplicate(e, "") ? new DuplicateKeyError("", false) : e;
      }
    }
    for (const name of have) if (!want.has(name)) await col.dropIndex(name);
  }
  async drop(collection: string): Promise<void> {
    assertName(collection);
    await this.db.collection(collection).drop().catch((e) => { if ((e as { code?: number }).code !== 26) throw e; });
  }
  async collections(): Promise<string[]> {
    return (await this.db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name).filter((n) => !n.startsWith("system.")).sort();
  }
  /** In the order on disk, which is nearly always the order they were added in. */
  async *scan(collection: string, pageSize = 500): AsyncIterable<Doc[]> {
    let page: Doc[] = [];
    for await (const d of this.db.collection(collection).find({}, { batchSize: pageSize, sort: { $natural: 1 } })) {
      const { _id, ...rest } = d;
      page.push({ ...rest, id: String(_id) });
      if (page.length === pageSize) { yield page; page = []; }
    }
    if (page.length) yield page;
  }
  async load(collection: string, docs: Doc[]): Promise<void> {
    assertName(collection);
    if (!docs.length) return;
    try { await this.db.collection(collection).bulkWrite(docs.map(({ id, ...rest }) => ({ replaceOne: { filter: { _id: id as never }, replacement: plain(rest), upsert: true } })), { ordered: true }); }
    catch (e) { throw duplicate(e, "") ?? e; }
  }
  /** For people: what is at the other end. */
  async about(): Promise<string> { return `MongoDB ${(await this.db.command({ buildInfo: 1 })).version}${(await this.hasTransactions()) ? "" : " (a single server, without transactions)"}`; }
  async close() { await this.client.close(); }
}
