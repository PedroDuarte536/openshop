import { createHash, randomUUID } from "node:crypto";
import pg from "pg";
import { assertField, assertName, assertPath, BatchError, DuplicateKeyError, indexName, indexPrefix, storable, type BatchOp, type Change, type Collection, type DataStore, type Doc, type Filter, type FindOptions, type IndexSpec, type Operators, type Scalar } from "@openshop/db";

// A table per collection: (id, data, seq). `data` is json, not jsonb, which would change the order of a document's fields.
// Everything is in a schema of its own, so the database can be shared with other programs.

type Query = (sql: string, params?: unknown[]) => Promise<pg.QueryResult>;
const codeOf = (e: unknown) => (e as { code?: string })?.code;
const NO_TABLE = "42P01", DEADLOCK = ["40P01", "40001"];
const MAX_NAME = 63;
const hash = (s: string, n: number) => createHash("sha256").update(s).digest("hex").slice(0, n);
const quote = (n: string) => `"${n.replaceAll('"', '""')}"`;
/** PostgreSQL can't store the character 0, nor halves of characters. */
const clean = (s: string) => JSON.parse(storable(JSON.stringify(s))) as string;
const json = (v: unknown) => storable(JSON.stringify(v));

/**
 * Values are compared and sorted through one text, made by `os_key` in the database and by this for parameters: nothing
 * for null, "n" and the number's bytes in an order that sorts, "s" and the text. So one index serves every type.
 * Long texts are cut (an index entry has a limit), with a hash that keeps them apart.
 */
const LONG = 800, KEPT = 150;
function keyOf(v: Scalar): string {
  if (typeof v === "string") { const s = clean(v); return `s${Buffer.byteLength(s) > LONG ? [...s].slice(0, KEPT).join("") + hash(s, 64) : s}`; }
  const b = Buffer.alloc(8), n = Number(v) + 0;
  b.writeDoubleBE(n);
  if (n < 0) for (let i = 0; i < 8; i++) b[i] ^= 0xff;
  return `n${n < 0 ? 0 : 1}${b.toString("hex")}`;
}
const number = (x: string) => `CASE WHEN ${x} >= 0 THEN 'n1' || encode(float8send(${x}), 'hex') ELSE 'n0' || translate(encode(float8send(${x}), 'hex'), '0123456789abcdef', 'fedcba9876543210') END`;
const FUNCTIONS = (schema: string) => `
CREATE FUNCTION ${schema}.os_key(v json) RETURNS text LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE t text := json_typeof(v); s text; n float8;
BEGIN
  IF t IS NULL OR t = 'null' THEN RETURN NULL; END IF;
  s := v #>> '{}';
  IF t = 'string' THEN RETURN 's' || CASE WHEN octet_length(s) > ${LONG} THEN left(s, ${KEPT}) || encode(sha256(convert_to(s, 'UTF8')), 'hex') ELSE s END; END IF;
  IF t = 'number' THEN n := s::float8 + 0; RETURN ${number("n")}; END IF;
  IF t = 'boolean' THEN n := CASE s WHEN 'true' THEN 1 ELSE 0 END; RETURN ${number("n")}; END IF;
  RETURN 'z' || encode(sha256(convert_to(s, 'UTF8')), 'hex');
END $$;
CREATE FUNCTION ${schema}.os_patch(data json, put json, gone text[], plus json) RETURNS json LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT coalesce(json_object_agg(k, v ORDER BY part, n), '{}'::json) FROM (
    SELECT 1 AS part, d.n, d.key AS k, CASE WHEN plus -> d.key IS NOT NULL THEN to_json(coalesce((data ->> d.key)::float8, 0) + (plus ->> d.key)::float8) ELSE coalesce(put -> d.key, d.value) END AS v
      FROM json_each(data) WITH ORDINALITY d(key, value, n) WHERE d.key <> ALL (gone)
    UNION ALL SELECT 2, p.n, p.key, p.value FROM json_each(put) WITH ORDINALITY p(key, value, n) WHERE data -> p.key IS NULL
    UNION ALL SELECT 3, a.n, a.key, a.value FROM json_each(plus) WITH ORDINALITY a(key, value, n) WHERE data -> a.key IS NULL AND put -> a.key IS NULL
  ) x
$$;`;

class PostgresCollection<T extends Doc> implements Collection<T> {
  private s: PostgresDataStore; private name: string; private run: Query;
  /** `q`: inside a transaction. */
  constructor(s: PostgresDataStore, name: string, q?: Query) { this.s = s; this.name = name; this.run = q ?? ((sql, p) => s.query(name, sql, p)); }
  private get table() { return this.s.table(this.name); }
  private out(r: { id: string; data: Record<string, unknown> }): T { return { ...r.data, id: r.id } as T; }
  private async change(id: string, sql: string, params: unknown[]): Promise<T | null> {
    try { const r = await this.run(sql, params); return r.rows[0] ? this.out(r.rows[0]) : null; } catch (e) { throw duplicate(e, id) ?? e; }
  }
  async insert(doc: Omit<T, "id"> & { id?: string }): Promise<T> {
    const { id: given, ...rest } = doc as Record<string, unknown>, id = (given as string | undefined) ?? randomUUID();
    try { await this.run(`INSERT INTO ${this.table} (id, data) VALUES ($1, $2)`, [clean(id), json(rest)]); } catch (e) { throw duplicate(e, id) ?? e; }
    return { ...rest, id } as T;
  }
  async get(id: string): Promise<T | null> {
    const r = await this.run(`SELECT id, data FROM ${this.table} WHERE id = $1`, [clean(id)]);
    return r.rows[0] ? this.out(r.rows[0]) : null;
  }
  async find(filter?: Filter, opts: FindOptions = {}): Promise<T[]> {
    const w = this.s.where(filter);
    const order = Object.entries(opts.sort ?? {}).map(([f, d]) => `${this.s.expression(f)} ${d === -1 ? "DESC NULLS LAST" : "ASC NULLS FIRST"}`);
    const page = `${opts.limit != null ? ` LIMIT ${Math.trunc(opts.limit)}` : ""}${opts.skip ? ` OFFSET ${Math.trunc(opts.skip)}` : ""}`;
    return (await this.run(`SELECT id, data FROM ${this.table}${w.sql} ORDER BY ${[...order, ...("id" in (opts.sort ?? {}) ? [] : ["seq"])].join(", ")}${page}`, w.params)).rows.map((r) => this.out(r));
  }
  async count(filter?: Filter): Promise<number> {
    const w = this.s.where(filter);
    return Number((await this.run(`SELECT count(*) AS n FROM ${this.table}${w.sql}`, w.params)).rows[0].n);
  }
  /** One statement, like `updateWhere`: what someone else changes at the same moment isn't lost. */
  async update(id: string, patch: Partial<Omit<T, "id">>): Promise<T | null> {
    const put: Record<string, unknown> = {}, gone: string[] = [];
    for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
      if (k === "id") continue;
      assertField(k);
      if (v === undefined) gone.push(k); else put[k] = v;
    }
    return this.change(id, `UPDATE ${this.table} SET data = ${this.s.schema}.os_patch(data, $2, $3, '{}') WHERE id = $1 RETURNING id, data`, [clean(id), json(put), gone]);
  }
  async delete(id: string): Promise<boolean> { return !!(await this.run(`DELETE FROM ${this.table} WHERE id = $1`, [clean(id)])).rowCount; }
  async deleteWhere(filter: Filter): Promise<number> {
    const w = this.s.where(filter);
    if (!w.sql) throw new Error("deleteWhere needs a filter");
    return (await this.run(`DELETE FROM ${this.table}${w.sql}`, w.params)).rowCount ?? 0;
  }
  async updateWhere(id: string, where: Filter, change: Change<T>): Promise<T | null> {
    const put: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(change.set ?? {})) { assertField(k); put[k] = v ?? null; }
    for (const [k, v] of Object.entries(change.inc ?? {})) { assertField(k); if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`Invalid increment for ${k}`); }
    const w = this.s.where(where, 3);
    return this.change(id, `UPDATE ${this.table} SET data = ${this.s.schema}.os_patch(data, $2, '{}', $3) WHERE id = $1${w.sql.replace(" WHERE ", " AND ")} RETURNING id, data`, [clean(id), json(put), json(change.inc ?? {}), ...w.params]);
  }
}

/** Null when it is another error. */
function duplicate(e: unknown, id: string): DuplicateKeyError | null {
  return codeOf(e) === "23505" ? new DuplicateKeyError(id, /_pkey$/.test((e as { constraint?: string }).constraint ?? "_pkey")) : null;
}

export class PostgresDataStore implements DataStore {
  private pool: pg.Pool;
  private name: string;
  private ready?: Promise<void>;
  /** Collections whose table exists, as far as this process knows. */
  private known = new Map<string, Promise<void>>();
  /** The schema's name, quoted. */
  readonly schema: string;
  /** Connects when it is first used. */
  constructor(url: string, schema = "openshop") {
    if (!/^[a-z_][a-z0-9_]{0,39}$/.test(schema)) throw new Error(`Invalid schema name: ${schema}`);
    this.name = schema; this.schema = quote(schema);
    this.pool = new pg.Pool({ connectionString: url, max: 10, connectionTimeoutMillis: 10_000, application_name: "openshop", keepAlive: true, allowExitOnIdle: true });
    // A connection that breaks while nobody uses it: the pool makes a new one.
    this.pool.on("error", (e) => console.error("PostgreSQL: a connection was lost:", e.message));
  }
  collection<T extends Doc = Doc>(name: string): Collection<T> { assertName(name); return new PostgresCollection<T>(this, name); }

  // ---------------------------------------------------------------- statements
  table(collection: string) { return `${this.schema}.${quote(collection.length <= MAX_NAME ? collection : `${collection.slice(0, 40)}_${hash(collection, 20)}`)}`; }
  /** What a field is compared and sorted by. Queries and indexes have to say it in the same words. */
  expression(field: string) { assertPath(field); return field === "id" ? "id" : `(${this.schema}.os_key(data #> '{${field.split(".").join(",")}}') COLLATE "C")`; }
  where(filter: Filter = {}, used = 0): { sql: string; params: unknown[] } {
    const parts: string[] = [], params: unknown[] = [];
    const p = (v: unknown) => `$${used + params.push(v)}`;
    for (const [field, cond] of Object.entries(filter)) {
      const x = this.expression(field), key = (v: Scalar) => (field === "id" ? clean(String(v)) : keyOf(v));
      for (const [op, v] of Object.entries((cond !== null && typeof cond === "object" ? cond : { $eq: cond }) as Operators)) {
        if (op === "$in") { const all = v as Scalar[], is = `${x} = ANY(${p(all.filter((y) => y !== null).map(key))}::text[])`; parts.push(all.includes(null) ? `(${x} IS NULL OR ${is})` : is); continue; }
        if (op === "$eq" || op === "$ne") { parts.push(v === null ? `${x} IS ${op === "$ne" ? "NOT " : ""}NULL` : `${x} ${op === "$ne" ? "<>" : "="} ${p(key(v as Scalar))}`); continue; }
        const sign = ({ $gt: ">", $gte: ">=", $lt: "<", $lte: "<=" } as Record<string, string>)[op];
        if (!sign) throw new Error(`Unsupported operator: ${op}`);
        if (v === null) { parts.push("false"); continue; }
        parts.push(`${x} ${sign} ${p(key(v as Scalar))}`);
        // Only values of the same type: numbers are "n…", text is "s…".
        if (field !== "id") parts.push(sign.startsWith(">") ? `${x} < '${typeof v === "string" ? "t" : "o"}'` : `${x} >= '${typeof v === "string" ? "s" : "n"}'`);
      }
    }
    return { sql: parts.length ? ` WHERE ${parts.join(" AND ")}` : "", params };
  }

  // ---------------------------------------------------------------- schema and tables
  /** Changes to the structure are made one at a time, also when several servers start together. */
  private async alone<T>(fn: (q: Query) => Promise<T>): Promise<T> {
    return this.transaction(async (q) => { await q("SELECT pg_advisory_xact_lock(hashtext($1))", [`openshop:${this.name}`]); return fn(q); });
  }
  private start(): Promise<void> {
    return (this.ready ??= (async () => {
      const enc = (await this.pool.query("SHOW server_encoding")).rows[0].server_encoding;
      if (enc !== "UTF8") throw new Error(`This PostgreSQL database stores text as ${enc}. OpenShop needs one made with ENCODING 'UTF8'.`);
      const made = async (q: Query) => (await q("SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = $1 AND p.proname = 'os_patch'", [this.name])).rowCount;
      if (!(await made((s, p) => this.pool.query(s, p)))) await this.alone(async (q) => {
        if (await made(q)) return;
        if (!(await q("SELECT 1 FROM pg_namespace WHERE nspname = $1", [this.name])).rowCount) await q(`CREATE SCHEMA ${this.schema}`);
        await q(FUNCTIONS(this.schema));
      });
      for (const n of await this.names()) this.known.set(n, Promise.resolve());
    })().catch((e) => { this.ready = undefined; throw e; }));
  }
  private async ensure(collection: string): Promise<void> {
    await this.start();
    let made = this.known.get(collection);
    if (!made) {
      made = this.alone(async (q) => {
        await q(`CREATE TABLE IF NOT EXISTS ${this.table(collection)} (id text COLLATE "C" PRIMARY KEY, data json NOT NULL, seq bigint GENERATED BY DEFAULT AS IDENTITY)`);
        // The name in full: a table's own name can only be so long.
        await q(`COMMENT ON TABLE ${this.table(collection)} IS '${collection}'`);
      }).catch((e) => { this.known.delete(collection); throw e; });
      this.known.set(collection, made);
    }
    return made;
  }
  private async names(): Promise<string[]> {
    return (await this.pool.query("SELECT obj_description(c.oid, 'pg_class') AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relkind = 'r' AND obj_description(c.oid, 'pg_class') IS NOT NULL", [this.name])).rows.map((r) => r.name as string).sort();
  }
  /** Another process may have dropped a table this one knows: then it is made again. */
  private async again<T>(collections: string[], fn: () => Promise<T>): Promise<T> {
    for (let first = true; ; first = false) {
      for (const c of collections) await this.ensure(c);
      try { return await fn(); } catch (e) { if (!first || codeOf(e) !== NO_TABLE) throw e; for (const c of collections) this.known.delete(c); }
    }
  }
  query(collection: string, sql: string, params: unknown[] = []): Promise<pg.QueryResult> { return this.again([collection], () => this.pool.query(sql, params)); }
  /** Two transactions that wait for each other: PostgreSQL ends one of them, and it is simply done again. */
  private async transaction<T>(fn: (q: Query) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      const c = await this.pool.connect();
      let broken: Error | undefined;
      try {
        await c.query("BEGIN");
        const r = await fn((sql, params) => c.query(sql, params as unknown[]));
        await c.query("COMMIT");
        return r;
      } catch (e) {
        await c.query("ROLLBACK").catch((x) => { broken = x; });
        if (!DEADLOCK.includes(codeOf(e) ?? "") || attempt === 8) throw e;
      } finally { c.release(broken); }
      await new Promise((ok) => setTimeout(ok, Math.random() * 20 * attempt));
    }
  }

  // ---------------------------------------------------------------- the rest of a DataStore
  async batch(ops: BatchOp[]): Promise<(Doc | null)[]> {
    for (const o of ops) assertName(o.collection);
    return this.again([...new Set(ops.map((o) => o.collection))], () => this.transaction(async (q) => {
      // Everything it changes is locked first, always in the same order: so two batches never wait for each other.
      for (const name of [...new Set(ops.map((o) => o.collection))].sort()) {
        const ids = ops.flatMap((o) => (o.collection === name && o.op !== "insert" ? [clean(o.id)] : []));
        if (ops.length > 1 && ids.length) await q(`SELECT 1 FROM ${this.table(name)} WHERE id = ANY($1::text[]) ORDER BY id FOR UPDATE`, [ids]);
      }
      const out: (Doc | null)[] = [];
      for (const [i, o] of ops.entries()) {
        const c = new PostgresCollection<Doc>(this, o.collection, q);
        const d = o.op === "insert" ? await c.insert(o.doc as Doc) : o.op === "delete" ? (await c.delete(o.id), null) : o.op === "update" ? await c.update(o.id, o.patch) : await c.updateWhere(o.id, o.where, o.change);
        if (!d && o.op !== "delete") throw new BatchError(i);
        out.push(d);
      }
      return out;
    }));
  }
  async setIndexes(collection: string, group: string, specs: IndexSpec[]): Promise<void> {
    assertName(collection); assertName(group);
    const prefix = `os_${hash(indexPrefix(collection, group), 24)}_`, want = new Map(specs.map((s) => [prefix + indexName(collection, group, s).slice(-12), s]));
    const columns = new Map([...want].map(([n, s]) => [n, s.fields.map((f) => `${this.expression(f)} ASC NULLS FIRST`).join(", ")]));
    await this.again([collection], () => this.alone(async (q) => {
      const have = (await q("SELECT indexname FROM pg_indexes WHERE schemaname = $1 AND starts_with(indexname, $2)", [this.name, prefix])).rows.map((r) => r.indexname as string);
      for (const [name, s] of want) if (!have.includes(name)) {
        try { await q(`CREATE ${s.unique ? "UNIQUE " : ""}INDEX ${quote(name)} ON ${this.table(collection)} (${columns.get(name)})`); }
        catch (e) { throw duplicate(e, "") ? new DuplicateKeyError("", false) : e; }
      }
      for (const name of have) if (!want.has(name)) await q(`DROP INDEX ${this.schema}.${quote(name)}`);
    }));
  }
  async drop(collection: string): Promise<void> {
    assertName(collection);
    await this.start();
    await this.alone((q) => q(`DROP TABLE IF EXISTS ${this.table(collection)}`));
    this.known.delete(collection);
  }
  async collections(): Promise<string[]> { await this.start(); return this.names(); }
  async *scan(collection: string, pageSize = 500): AsyncIterable<Doc[]> {
    for (let last = "0"; ;) {
      const rows = (await this.query(collection, `SELECT seq, id, data FROM ${this.table(collection)} WHERE seq > $1 ORDER BY seq LIMIT ${pageSize}`, [last])).rows;
      if (rows.length) yield rows.map((r) => ({ ...r.data, id: r.id }) as Doc);
      if (rows.length < pageSize) return;
      last = rows.at(-1)!.seq;
    }
  }
  async load(collection: string, docs: Doc[]): Promise<void> {
    const all = docs.map(({ id, ...rest }) => [clean(id), json(rest)]);
    try {
      if (docs.length) await this.query(collection, `INSERT INTO ${this.table(collection)} (id, data) SELECT i, d::json FROM unnest($1::text[], $2::text[]) WITH ORDINALITY u(i, d, n) ORDER BY n ON CONFLICT (id) DO UPDATE SET data = excluded.data`, [all.map((x) => x[0]), all.map((x) => x[1])]);
      else await this.ensure(collection);
    } catch (e) { throw duplicate(e, "") ?? e; }
  }
  /** For people: what is at the other end. */
  async about(): Promise<string> { return `PostgreSQL ${String((await this.pool.query("SHOW server_version")).rows[0].server_version).split(" ")[0]}`; }
  async close(): Promise<void> { await this.pool.end(); }
}
