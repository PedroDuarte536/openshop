// A stand-in for MongoDB, for when there is none: a small server that speaks MongoDB's protocol, so the real driver and
// the whole adapter run against it. It knows what the adapter uses and keeps everything in memory. It is NOT MongoDB:
// run the tests with MONGO_URL before relying on a real one.
// On its own: node packages/db/test/pretend-mongo.ts 27117 [file to keep the data in]
import { createServer, type Socket } from "node:net";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { BSON } from "mongodb";

type D = Record<string, any>;
interface Index { name: string; key: Record<string, 1>; unique?: boolean; partialFilterExpression?: D }
/** `ids`: sorted, made when a query needs them. */
interface Col { docs: Map<string, D>; indexes: Index[]; ids?: string[] | null }

// ---------------------------------------------------------------- values, compared as MongoDB does
const at = (d: D, path: string): unknown => path.split(".").reduce<any>((v, k) => (v && typeof v === "object" && !Array.isArray(v) && Object.hasOwn(v, k) ? v[k] : undefined), d);
const rank = (v: unknown) => (v === undefined || v === null ? 1 : typeof v === "number" ? 2 : typeof v === "string" ? 3 : Array.isArray(v) ? 5 : typeof v === "object" ? 4 : 8);
const cmp = (a: any, b: any): number => {
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  if (typeof a === "string") return Buffer.compare(Buffer.from(a), Buffer.from(b));
  if (a === null || a === undefined) return 0;
  if (typeof a === "object") { const x = JSON.stringify(a), y = JSON.stringify(b); return x < y ? -1 : x > y ? 1 : 0; }
  return a < b ? -1 : a > b ? 1 : 0;
};
const TYPES: Record<string, (v: unknown) => boolean> = { string: (v) => typeof v === "string", number: (v) => typeof v === "number", bool: (v) => typeof v === "boolean" };
const equals = (v: unknown, x: unknown): boolean => (x === null ? v === null || v === undefined : cmp(v, x) === 0 || (Array.isArray(v) && v.some((y) => cmp(y, x) === 0)));
function matches(d: D, filter: D): boolean {
  return Object.entries(filter).every(([path, cond]) => {
    const v = at(d, path), same = (x: unknown) => rank(v) === rank(x);
    if (cond === null || typeof cond !== "object") return equals(v, cond);
    return Object.entries(cond as D).every(([op, x]) => {
      switch (op) {
        case "$eq": return equals(v, x);
        case "$ne": return !equals(v, x);
        case "$in": return x.some((y: unknown) => equals(v, y));
        case "$nin": return !x.some((y: unknown) => equals(v, y));
        case "$gt": return same(x) && cmp(v, x) > 0;
        case "$gte": return same(x) && cmp(v, x) >= 0;
        case "$lt": return same(x) && cmp(v, x) < 0;
        case "$lte": return same(x) && cmp(v, x) <= 0;
        case "$type": return x.some((t: string) => TYPES[t](v));
        default: throw fail(2, `unknown operator: ${op}`);
      }
    });
  });
}
const fail = (code: number, errmsg: string, more: D = {}) => Object.assign(new Error(errmsg), { reply: { ok: 0, code, errmsg, ...more } });

// ---------------------------------------------------------------- commands
class Data {
  cols = new Map<string, Col>();
  col(ns: string) { let c = this.cols.get(ns); if (!c) { c = { docs: new Map(), indexes: [{ name: "_id_", key: { _id: 1 } }] }; this.cols.set(ns, c); } return c; }
  check(ns: string, c: Col, d: D, only = c.indexes) {
    for (const i of only) {
      if (!i.unique || (i.partialFilterExpression && !matches(d, i.partialFilterExpression))) continue;
      for (const o of c.docs.values()) if (o._id !== d._id && (!i.partialFilterExpression || matches(o, i.partialFilterExpression)) && Object.keys(i.key).every((k) => cmp(at(o, k), at(d, k)) === 0))
        throw fail(11000, `E11000 duplicate key error collection: ${ns} index: ${i.name}`, { keyPattern: i.key });
    }
  }
  put(ns: string, c: Col, d: D) { this.check(ns, c, d); if (!c.docs.has(d._id)) c.ids = null; c.docs.set(d._id, d); }
  change(d: D, u: D): D {
    if (!Object.keys(u).some((k) => k.startsWith("$"))) return { _id: d._id, ...u };
    const out = { ...d };
    for (const [k, v] of Object.entries(u.$set ?? {})) out[k] = v;
    for (const k of Object.keys(u.$unset ?? {})) delete out[k];
    for (const [k, v] of Object.entries(u.$inc ?? {})) { if (out[k] !== undefined && typeof out[k] !== "number") throw fail(14, "Cannot apply $inc to a value of non-numeric type"); out[k] = (out[k] ?? 0) + (v as number); }
    return out;
  }
  select(ns: string, filter: D = {}, sort: D = {}, max = Infinity) {
    const c = this.cols.get(ns), id = typeof filter._id === "object" && filter._id ? filter._id as D : { $eq: filter._id }, out: D[] = [];
    if (!c) return out;
    const keys = Object.entries(sort).filter(([k]) => k !== "$natural") as [string, number][];
    const known = typeof id.$eq === "string" ? [id.$eq] : Array.isArray(id.$in) ? [...new Set(id.$in as string[])] : null;
    // As an index on _id does it: by id, or a stretch of ids in their order.
    if (known) { for (const i of known) { const d = c.docs.get(i); if (d && matches(d, filter)) out.push(d); } }
    else if (keys.length === 1 && keys[0][0] === "_id" && keys[0][1] === 1) {
      const ids = (c.ids ??= [...c.docs.keys()].sort(cmp)), from = id.$gt ?? id.$gte, to = id.$lte ?? id.$lt;
      let lo = 0;
      if (from !== undefined) for (let hi = ids.length; lo < hi; ) { const mid = (lo + hi) >> 1; if (cmp(ids[mid], from) < 0) lo = mid + 1; else hi = mid; }
      for (; lo < ids.length && out.length < max && (to === undefined || cmp(ids[lo], to) <= 0); lo++) { const d = c.docs.get(ids[lo])!; if (matches(d, filter)) out.push(d); }
      return out;
    } else for (const d of c.docs.values()) if (matches(d, filter)) out.push(d);
    return keys.length ? out.sort((a, b) => { for (const [k, dir] of keys) { const x = cmp(at(a, k), at(b, k)); if (x) return x * dir; } return 0; }) : out;
  }
}

/** `replicaSet`: has transactions, one after the other. `file`: read at the start, and written a moment after every change. */
export async function pretendMongo(opts: { port?: number; replicaSet?: boolean; file?: string } = {}): Promise<{ url: string; port: number; close(): Promise<void> }> {
  const data = new Data(), cursors = new Map<number, { ns: string; rest: D[]; size: number }>(), sockets = new Set<Socket>();
  let nextCursor = 1, timer: NodeJS.Timeout | undefined, turn: Promise<void> = Promise.resolve();
  const open = new Map<string, { before: Map<string, Col>; done: () => void }>();
  if (opts.file && existsSync(opts.file)) for (const [ns, c] of JSON.parse(readFileSync(opts.file, "utf8"))) data.cols.set(ns, { docs: new Map(c.docs.map((d: D) => [d._id, d])), indexes: c.indexes });
  const save = () => { writeFileSync(`${opts.file}.new`, JSON.stringify([...data.cols].map(([ns, c]) => [ns, { docs: [...c.docs.values()], indexes: c.indexes }]))); renameSync(`${opts.file}.new`, opts.file!); };
  const page = (ns: string, docs: D[], size: number, first: boolean) => {
    const now = docs.slice(0, size), rest = docs.slice(size), id = rest.length ? nextCursor++ : 0;
    if (id) cursors.set(id, { ns, rest, size });
    return { cursor: { id: BSON.Long.fromNumber(id), ns, [first ? "firstBatch" : "nextBatch"]: now }, ok: 1 };
  };

  function run(name: string, c: D, port: number): D {
    const ns = `${c.$db}.${c[name]}`;
    switch (name) {
      case "hello": case "ismaster": case "isMaster":
        return { helloOk: true, isWritablePrimary: true, ismaster: true, maxBsonObjectSize: 16777216, maxMessageSizeBytes: 48000000, maxWriteBatchSize: 100000, localTime: new Date(), logicalSessionTimeoutMinutes: 30, connectionId: 1, minWireVersion: 0, maxWireVersion: 21, readOnly: false, ...(opts.replicaSet ? { setName: "pretend", hosts: [`127.0.0.1:${port}`], me: `127.0.0.1:${port}`, primary: `127.0.0.1:${port}`, setVersion: 1 } : {}), ok: 1 };
      case "buildInfo": case "buildinfo": return { version: "0.0.0-pretend", versionArray: [0, 0, 0, 0], ok: 1 };
      case "ping": case "endSessions": case "killCursors": return { ok: 1 };
      case "find": {
        let docs = data.select(ns, c.filter, c.sort, c.limit ? c.limit + (c.skip ?? 0) : Infinity);
        if (c.skip) docs = docs.slice(c.skip);
        if (c.limit) docs = docs.slice(0, c.limit);
        return page(ns, docs, c.singleBatch ? Infinity : c.batchSize ?? 101, true);
      }
      case "getMore": {
        const id = Number(c.getMore), cur = cursors.get(id);
        cursors.delete(id);
        if (!cur) throw fail(43, "cursor not found");
        return page(cur.ns, cur.rest, c.batchSize ?? cur.size, false);
      }
      // The driver counts with [{ $match }, { $group: { _id: 1, n: { $sum: 1 } } }].
      case "aggregate": { const n = data.select(ns, c.pipeline.find((p: D) => p.$match)?.$match).length; return page(ns, n ? [{ _id: 1, n }] : [], 101, true); }
      case "insert": {
        const col = data.col(ns), writeErrors: D[] = [];
        let n = 0;
        for (const [index, d] of (c.documents as D[]).entries()) {
          try { if (col.docs.has(d._id)) throw fail(11000, `E11000 duplicate key error collection: ${ns} index: _id_`, { keyPattern: { _id: 1 } }); data.put(ns, col, d); n++; }
          catch (e) { writeErrors.push({ index, ...(e as { reply: D }).reply }); break; }
        }
        return { n, ...(writeErrors.length ? { writeErrors } : {}), ok: 1 };
      }
      case "update": {
        const col = data.col(ns), upserted: D[] = [];
        let n = 0;
        for (const [index, u] of (c.updates as D[]).entries()) {
          const [d] = data.select(ns, u.q);
          try {
            if (d) data.put(ns, col, data.change(d, u.u)); else if (u.upsert) { const _id = u.q._id?.$eq ?? u.q._id; data.put(ns, col, data.change({ _id }, u.u)); upserted.push({ index, _id }); } else continue;
          } catch (e) { return { n, writeErrors: [{ index, ...(e as { reply: D }).reply }], ok: 1 }; }
          n++;
        }
        return { n, nModified: n - upserted.length, ...(upserted.length ? { upserted } : {}), ok: 1 };
      }
      case "delete": {
        let n = 0;
        for (const x of c.deletes as D[]) for (const d of data.select(ns, x.q).slice(0, x.limit || undefined)) { const k = data.col(ns); k.docs.delete(d._id); k.ids = null; n++; }
        return { n, ok: 1 };
      }
      case "findAndModify": {
        const [d] = data.select(ns, c.query);
        if (!d) return { lastErrorObject: { n: 0, updatedExisting: false }, value: null, ok: 1 };
        const after = data.change(d, c.update);
        data.put(ns, data.col(ns), after);
        return { lastErrorObject: { n: 1, updatedExisting: true }, value: c.new ? after : d, ok: 1 };
      }
      case "createIndexes": {
        const col = data.col(ns);
        for (const i of c.indexes as Index[]) if (!col.indexes.some((x) => x.name === i.name)) {
          for (const d of col.docs.values()) data.check(ns, col, d, [i]);
          if (col.indexes.some((x) => JSON.stringify(x.key) === JSON.stringify(i.key))) throw fail(85, "Index already exists with a different name");
          col.indexes.push(i);
        }
        return { ok: 1 };
      }
      case "listIndexes": { const col = data.cols.get(ns); if (!col) throw fail(26, "ns does not exist"); return page(ns, col.indexes.map((i) => ({ v: 2, ...i })), 1000, true); }
      case "dropIndexes": { const col = data.col(ns); col.indexes = col.indexes.filter((i) => i.name !== c.index); return { ok: 1 }; }
      case "listCollections": return page(`${c.$db}.$cmd.listCollections`, [...data.cols.keys()].filter((k) => k.startsWith(`${c.$db}.`)).map((k) => ({ name: k.slice(c.$db.length + 1), type: "collection" })), 100_000, true);
      case "drop": if (!data.cols.delete(ns)) throw fail(26, "ns not found"); return { ok: 1 };
      case "dropDatabase": for (const k of [...data.cols.keys()]) if (k.startsWith(`${c.$db}.`)) data.cols.delete(k); return { ok: 1 };
      default: throw fail(59, `no such command: '${name}'`);
    }
  }
  const WRITES = ["insert", "update", "delete", "findAndModify", "createIndexes", "dropIndexes", "drop", "dropDatabase"];
  async function answer(c: D, port: number): Promise<D> {
    const name = Object.keys(c)[0], tx = c.autocommit === false ? `${c.lsid.id.toString("hex")}:${c.txnNumber}` : null;
    try {
      if (tx && c.startTransaction) {
        if (!opts.replicaSet) throw fail(20, "Transaction numbers are only allowed on a replica set member or mongos");
        const before = turn;
        let done!: () => void;
        turn = new Promise((ok) => { done = ok; });
        await before;
        open.set(tx, { before: new Map([...data.cols].map(([k, v]) => [k, { docs: new Map(v.docs), indexes: v.indexes }])), done });
      }
      if (tx && (name === "commitTransaction" || name === "abortTransaction")) {
        const t = open.get(tx);
        if (t && name === "abortTransaction") data.cols = t.before;
        open.delete(tx);
        t?.done();
        return { ok: 1 };
      }
      // Whoever isn't in a transaction waits until the one that is going on has ended.
      if (!tx && opts.replicaSet && WRITES.includes(name)) while (open.size) await turn;
      return run(name, c, port);
    } catch (e) {
      const r = (e as { reply?: D }).reply;
      if (!r) { console.error("pretend-mongo:", name, e); return { ok: 0, code: 1, errmsg: String(e) }; }
      return r;
    } finally { if (opts.file && WRITES.includes(name)) { clearTimeout(timer); timer = setTimeout(save, 200); } }
  }

  // ---------------------------------------------------------------- the protocol
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket)).on("error", () => undefined);
    let buf: Buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 16 && buf.length >= buf.readInt32LE(0)) {
        const msg = buf.subarray(0, buf.readInt32LE(0));
        buf = buf.subarray(msg.length);
        const id = msg.readInt32LE(4), op = msg.readInt32LE(12), port = (server.address() as { port: number }).port;
        const read = (b: Buffer) => BSON.deserialize(b, { promoteValues: true, promoteLongs: true }) as D;
        const send = (code: number, head: Buffer, body: D) => {
          const b = BSON.serialize(body, { ignoreUndefined: true }), h = Buffer.alloc(16);
          h.writeInt32LE(16 + head.length + b.length, 0); h.writeInt32LE(id, 8); h.writeInt32LE(code, 12);
          if (socket.writable) socket.write(Buffer.concat([h, head, b]));
        };
        if (op === 2004) { // the first "hello" comes in an older form
          const end = msg.indexOf(0, 20), head = Buffer.alloc(20);
          head.writeInt32LE(1, 16);
          void answer(read(msg.subarray(end + 9)), port).then((r) => send(1, head, r));
          continue;
        }
        let c: D = {}, p = 20;
        const lists: D = {};
        while (p < msg.length - (msg.readInt32LE(16) & 1 ? 4 : 0)) {
          const kind = msg[p++], size = msg.readInt32LE(p);
          if (kind === 0) c = read(msg.subarray(p, p + size));
          else {
            let q = msg.indexOf(0, p + 4) + 1;
            const list: D[] = (lists[msg.toString("utf8", p + 4, q - 1)] = []);
            while (q < p + size) { const n = msg.readInt32LE(q); list.push(read(msg.subarray(q, q + n))); q += n; }
          }
          p += size;
        }
        void answer({ ...c, ...lists }, port).then((r) => send(2013, Buffer.alloc(5), r));
      }
    });
  });
  await new Promise<void>((ok, no) => server.once("error", no).listen(opts.port ?? 0, "127.0.0.1", ok));
  const port = (server.address() as { port: number }).port;
  return {
    port, url: `mongodb://127.0.0.1:${port}`,
    close: async () => { for (const s of sockets) s.destroy(); clearTimeout(timer); if (opts.file) save(); await new Promise((ok) => server.close(ok)); },
  };
}

if (import.meta.main) {
  const s = await pretendMongo({ port: Number(process.argv[2] ?? 27117), file: process.argv[3] });
  console.log(`A stand-in for MongoDB is listening: ${s.url}`);
  for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => void s.close().then(() => process.exit(0)));
}
