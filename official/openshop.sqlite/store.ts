import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { assertField, assertName, assertPath, BatchError, DuplicateKeyError, indexName, indexPrefix, type BatchOp, type Change, type Collection, type DataStore, type Doc, type Filter, type FindOptions, type IndexSpec, type Operators } from "@openshop/db";

/** Null when it is another error. A unique index is reported by its name, the primary key as "table.id". */
function duplicate(e: unknown, id: string): DuplicateKeyError | null {
  const err = e as { errcode?: number; message?: string };
  if (err?.errcode !== 1555 && err?.errcode !== 2067 && !/UNIQUE constraint failed/.test(err?.message ?? "")) return null;
  return new DuplicateKeyError(id, !/index '/.test(err.message ?? ""));
}
const jsonPath = (field: string) => { assertPath(field); return `$.${field}`; };

const OPS: Record<string, string> = {
  $eq: "=", $ne: "!=", $gt: ">", $gte: ">=", $lt: "<", $lte: "<=",
};

function toParam(v: unknown): string | number | null {
  if (typeof v === "boolean") return v ? 1 : 0;
  return v as string | number | null;
}

function buildWhere(filter: Filter = {}): { sql: string; params: (string | number | null)[] } {
  const parts: string[] = [];
  const params: (string | number | null)[] = [];
  for (const [field, cond] of Object.entries(filter)) {
    const expr = field === "id" ? "id" : `json_extract(data, '${jsonPath(field)}')`;
    if (cond === null) { parts.push(`${expr} IS NULL`); continue; }
    if (typeof cond !== "object") { parts.push(`${expr} = ?`); params.push(toParam(cond)); continue; }
    for (const [op, val] of Object.entries(cond as Operators)) {
      if (op === "$in") {
        // One parameter for the whole list: SQLite allows only so many.
        const arr = val as unknown[], values = arr.filter((v) => v !== null).map(toParam);
        const is = `${expr} IN (SELECT value FROM json_each(?))`;
        parts.push(arr.length > values.length ? `(${expr} IS NULL OR ${is})` : is);
        params.push(JSON.stringify(values));
      } else if (OPS[op]) {
        if (val === null) parts.push(`${expr} ${op === "$ne" ? "IS NOT" : "IS"} NULL`);
        else { parts.push(`${expr} ${OPS[op]} ?`); params.push(toParam(val)); }
      } else throw new Error(`Unsupported operator: ${op}`);
    }
  }
  return { sql: parts.length ? `WHERE ${parts.join(" AND ")}` : "", params };
}

class SqliteCollection<T extends Doc> implements Collection<T> {
  private db: DatabaseSync;
  private table: string;
  constructor(db: DatabaseSync, table: string) {
    this.db = db;
    this.table = table;
    db.exec(`CREATE TABLE IF NOT EXISTS ${table} (id TEXT PRIMARY KEY, data TEXT NOT NULL)`);
  }
  private change(id: string, sql: string, params: (string | number | null)[]) {
    try { return this.db.prepare(sql).get(...params); } catch (e) { throw duplicate(e, id) ?? e; }
  }
  private parse(row: unknown): T {
    const { id, data } = row as { id: string; data: string };
    return { ...JSON.parse(data), id } as T;
  }
  // Writes have a synchronous form, so a batch can run them in one transaction with nothing in between.
  async insert(doc: Omit<T, "id"> & { id?: string }): Promise<T> { return this.insertNow(doc); }
  insertNow(doc: Omit<T, "id"> & { id?: string }): T {
    const id = doc.id ?? randomUUID();
    const { id: _ignored, ...rest } = doc as Record<string, unknown>;
    try { this.db.prepare(`INSERT INTO ${this.table} (id, data) VALUES (?, ?)`).run(id, JSON.stringify(rest)); }
    catch (e) { throw duplicate(e, id) ?? e; }
    return { ...rest, id } as T;
  }
  loadNow(docs: Doc[]): void {
    const put = this.db.prepare(`INSERT INTO ${this.table} (id, data) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET data = excluded.data`);
    for (const { id, ...rest } of docs) put.run(id, JSON.stringify(rest));
  }
  pageAfter(rowid: number, limit: number): { docs: Doc[]; last: number } {
    const rows = this.db.prepare(`SELECT rowid AS n, id, data FROM ${this.table} WHERE rowid > ? ORDER BY rowid LIMIT ?`).all(rowid, limit);
    return { docs: rows.map((r) => this.parse(r)), last: Number(rows.at(-1)?.n ?? rowid) };
  }
  async get(id: string): Promise<T | null> {
    const row = this.db.prepare(`SELECT id, data FROM ${this.table} WHERE id = ?`).get(id);
    return row ? this.parse(row) : null;
  }
  async find(filter?: Filter, opts: FindOptions = {}): Promise<T[]> {
    const { sql, params } = buildWhere(filter);
    const order = Object.entries(opts.sort ?? {})
      .map(([f, d]) => `${f === "id" ? "id" : `json_extract(data, '${jsonPath(f)}')`} ${d === -1 ? "DESC" : "ASC"}`)
      .join(", ");
    let q = `SELECT id, data FROM ${this.table} ${sql}`;
    if (order) q += ` ORDER BY ${order}`;
    if (opts.limit != null || opts.skip) q += ` LIMIT ${Math.trunc(opts.limit ?? -1)} OFFSET ${Math.trunc(opts.skip ?? 0)}`;
    return this.db.prepare(q).all(...params).map((r) => this.parse(r));
  }
  async count(filter?: Filter): Promise<number> {
    const { sql, params } = buildWhere(filter);
    const row = this.db.prepare(`SELECT COUNT(*) AS n FROM ${this.table} ${sql}`).get(...params) as { n: number };
    return row.n;
  }
  /**
   * One UPDATE … RETURNING statement: each top-level field is replaced with json_set (nested objects are replaced,
   * not merged, like Mongo's $set), and `undefined` removes the field. Reading and writing in separate steps would
   * let a concurrent `updateWhere` (e.g. a checkout's stock decrement) be overwritten with the old value.
   */
  async update(id: string, patch: Partial<Omit<T, "id">>): Promise<T | null> { return this.updateNow(id, patch); }
  updateNow(id: string, patch: Partial<Omit<T, "id">>): T | null {
    let expr = "data";
    const params: (string | number | null)[] = [];
    for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
      if (k === "id") continue;
      assertField(k);
      if (v === undefined) { expr = `json_remove(${expr}, '${jsonPath(k)}')`; continue; }
      expr = `json_set(${expr}, '${jsonPath(k)}', json(?))`;
      params.push(JSON.stringify(v));
    }
    const row = this.change(id, `UPDATE ${this.table} SET data = ${expr} WHERE id = ? RETURNING id, data`, [...params, id]);
    return row ? this.parse(row) : null;
  }
  async delete(id: string): Promise<boolean> { return this.deleteNow(id); }
  deleteNow(id: string): boolean {
    return this.db.prepare(`DELETE FROM ${this.table} WHERE id = ?`).run(id).changes > 0;
  }
  async deleteWhere(filter: Filter): Promise<number> {
    const { sql, params } = buildWhere(filter);
    if (!sql) throw new Error("deleteWhere needs a filter");
    return Number(this.db.prepare(`DELETE FROM ${this.table} ${sql}`).run(...params).changes);
  }
  /** One UPDATE … WHERE … RETURNING statement, so the check and the change can't be separated. */
  async updateWhere(id: string, where: Filter, change: Change<T>): Promise<T | null> { return this.updateWhereNow(id, where, change); }
  updateWhereNow(id: string, where: Filter, change: Change<T>): T | null {
    let expr = "data";
    const params: (string | number | null)[] = [];
    for (const [k, v] of Object.entries(change.set ?? {})) {
      assertField(k);
      expr = `json_set(${expr}, '${jsonPath(k)}', json(?))`;
      params.push(JSON.stringify(v ?? null));
    }
    for (const [k, v] of Object.entries(change.inc ?? {})) {
      assertField(k);
      if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`Invalid increment for ${k}`);
      expr = `json_set(${expr}, '${jsonPath(k)}', COALESCE(json_extract(data, '${jsonPath(k)}'), 0) + ?)`;
      params.push(v);
    }
    const w = buildWhere(where);
    const cond = w.sql ? ` AND ${w.sql.slice("WHERE ".length)}` : "";
    const row = this.change(id, `UPDATE ${this.table} SET data = ${expr} WHERE id = ?${cond} RETURNING id, data`, [...params, id, ...w.params]);
    return row ? this.parse(row) : null;
  }
}

export class SqliteDataStore implements DataStore {
  private db: DatabaseSync;
  constructor(path = ":memory:") {
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA busy_timeout = 10000; PRAGMA journal_mode = WAL;");
  }
  collection<T extends Doc = Doc>(name: string): Collection<T> {
    assertName(name);
    return new SqliteCollection<T>(this.db, name);
  }
  async batch(ops: BatchOp[]): Promise<(Doc | null)[]> {
    const cols = new Map<string, SqliteCollection<Doc>>();
    for (const o of ops) if (!cols.has(o.collection)) { assertName(o.collection); cols.set(o.collection, new SqliteCollection<Doc>(this.db, o.collection)); }
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = ops.map((o, i) => {
        const c = cols.get(o.collection)!;
        if (o.op === "insert") return c.insertNow(o.doc as Doc);
        if (o.op === "delete") { c.deleteNow(o.id); return null; }
        const d = o.op === "update" ? c.updateNow(o.id, o.patch) : c.updateWhereNow(o.id, o.where, o.change);
        if (!d) throw new BatchError(i);
        return d;
      });
      this.db.exec("COMMIT");
      return out;
    } catch (e) { this.db.exec("ROLLBACK"); throw e; }
  }
  async setIndexes(collection: string, group: string, specs: IndexSpec[]): Promise<void> {
    assertName(collection); assertName(group);
    new SqliteCollection(this.db, collection);
    const want = new Map(specs.map((s) => [indexName(collection, group, s), s]));
    const have = (this.db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = ?").all(collection) as { name: string }[]).map((r) => r.name).filter((n) => n.startsWith(indexPrefix(collection, group)));
    // The expressions must be written exactly like the ones queries use, or SQLite ignores the index.
    for (const [name, s] of want) if (!have.includes(name)) {
      const cols = s.fields.map((f) => (f === "id" ? "id" : `json_extract(data, '${jsonPath(f)}')`)).join(", ");
      try { this.db.exec(`CREATE ${s.unique ? "UNIQUE " : ""}INDEX ${name} ON ${collection} (${cols})`); } catch (e) { throw duplicate(e, "") ?? e; }
    }
    for (const name of have) if (!want.has(name)) this.db.exec(`DROP INDEX ${name}`);
  }
  async drop(collection: string): Promise<void> {
    assertName(collection);
    this.db.exec(`DROP TABLE IF EXISTS ${collection}`);
  }
  async collections(): Promise<string[]> {
    return (this.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name").all() as { name: string }[]).map((r) => r.name);
  }
  async *scan(collection: string, pageSize = 500): AsyncIterable<Doc[]> {
    const c = this.collection(collection) as SqliteCollection<Doc>;
    for (let last = -1; ;) {
      const page = c.pageAfter(last, pageSize);
      if (page.docs.length) yield page.docs;
      if (page.docs.length < pageSize) return;
      last = page.last;
    }
  }
  async load(collection: string, docs: Doc[]): Promise<void> {
    const c = this.collection(collection) as SqliteCollection<Doc>;
    this.db.exec("BEGIN IMMEDIATE");
    try { c.loadNow(docs); this.db.exec("COMMIT"); } catch (e) { this.db.exec("ROLLBACK"); throw duplicate(e, "") ?? e; }
  }
  async close() { this.db.close(); }
}
