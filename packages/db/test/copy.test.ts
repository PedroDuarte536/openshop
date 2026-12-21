import assert from "node:assert/strict";
import { after, test } from "node:test";
import { MongoDataStore } from "@openshop/db-mongo/store";
import { PostgresDataStore } from "@openshop/db-postgres/store";
import { SqliteDataStore } from "@openshop/db-sqlite/store";
import { copyAll, copyChanges, CopyError } from "../src/copy.ts";
import { StoreBusyError, SwitchableStore } from "../src/switchable.ts";
import type { DataStore, Doc } from "../src/types.ts";
import { pretendMongo } from "./pretend-mongo.ts";

const mongo = await pretendMongo(), cleanup: (() => Promise<unknown>)[] = [() => mongo.close()];
after(async () => { for (const c of cleanup.reverse()) await c(); });
let n = 0;
const databases: Record<string, () => DataStore> = {
  SQLite: () => new SqliteDataStore(":memory:"),
  MongoDB: () => { const s = new MongoDataStore(mongo.url, `copy${n++}`); cleanup.push(() => s.close()); return s; },
  ...(process.env.POSTGRES_URL ? { PostgreSQL: () => { const schema = `copy_${process.pid}_${n++}`, s = new PostgresDataStore(process.env.POSTGRES_URL!, schema); cleanup.push(async () => { await s.query("x", `DROP SCHEMA ${schema} CASCADE`); await s.close(); }); return s; } } : {}),
};
async function all(s: DataStore): Promise<Record<string, Doc[]>> {
  const out: Record<string, Doc[]> = {};
  for (const c of await s.collections()) { out[c] = []; for await (const p of s.scan(c)) out[c].push(...p); }
  return out;
}
const random = (k: number) => Array.from({ length: k }, () => Math.random().toString(36).slice(2)).join("-");

for (const [a, from] of Object.entries(databases)) for (const [b, to] of Object.entries(databases)) if (a !== b) test(`everything moves from ${a} to ${b}, also what changes meanwhile`, async () => {
  const x = from(), y = to(), big = x.collection<{ id: string; n: number; of?: unknown }>("big");
  for (let i = 0; i < 130; i++) await big.insert({ id: `${random(1)}é${i % 7}`, n: i, of: { z: i, a: ["x", null, { q: 0.1 * i }] } });
  await x.collection("odd").insert({ id: "1", text: "a\0b \ud83d 🌍 \\u0000 \\", none: null });
  await x.collection("empty").count();
  await x.load("empty", []);
  const pages: number[] = [];
  assert.equal(await copyAll(x, y, { pageSize: 40, onProgress: (p) => pages.push(p.documents) }), 131);
  assert.ok(pages.length >= 4);
  assert.equal(await copyChanges(x, y, { pageSize: 40 }), 0, "and the comparison agrees");
  assert.deepEqual((await all(y)).big, (await all(x)).big, "in the same order");
  if (a !== "MongoDB" && b !== "MongoDB") assert.deepEqual((await all(y)).empty, [], "MongoDB has no empty collections");
  // Changed, removed and added documents, and collections.
  const docs = await big.find({}, { sort: { n: 1 } });
  for (const i of [0, 39, 40, 41, 129]) await big.update(docs[i].id, { n: -i - 1 });
  for (const i of [1, 80, 128]) await big.delete(docs[i].id);
  for (const id of ["", "\u{10ffff}", "aaa"]) await big.insert({ id: `${id}new`, n: 1000 });
  await y.collection("big").insert({ id: "only here", n: 1 });
  await y.collection("left_over").insert({ id: "1" });
  await x.drop("empty");
  await x.collection("later").insert({ id: "1" });
  assert.equal(await copyChanges(x, y, { pageSize: 40 }), 5 + 3 + 3 + 1 + 1 + 1 + (a === "MongoDB" || b === "MongoDB" ? 0 : 1));
  assert.equal(await copyChanges(x, y, { pageSize: 40 }), 0);
  const byId = async (s: DataStore) => JSON.stringify(await s.collection("big").find({}, { sort: { id: 1 } }));
  assert.equal(await byId(y), await byId(x));
  assert.deepEqual(await y.collections(), ["big", "later", "odd"]);
});

test("copying can be stopped", async () => {
  const x = new SqliteDataStore(), y = new SqliteDataStore(), stop = new AbortController();
  for (let i = 0; i < 50; i++) await x.collection("a").insert({ id: `${i}` });
  await assert.rejects(() => copyAll(x, y, { pageSize: 10, signal: stop.signal, onProgress: (p) => { if (p.documents >= 20) stop.abort(); } }), { name: "AbortError" });
  assert.equal(await y.collection("a").count(), 20);
});

test("with `verify`, a database that doesn't keep what it is given, or a second writer, is noticed", async () => {
  class Forgets extends SqliteDataStore { override async load(c: string, docs: Doc[]) { return super.load(c, docs.map((d) => ({ ...d, n: 0 }))); } }
  const x = new SqliteDataStore();
  for (let i = 0; i < 5; i++) await x.collection("a").insert({ id: `${i}`, n: i });
  await assert.rejects(() => copyChanges(x, new Forgets(), { verify: true }), (e) => e instanceof CopyError && /a, 1/.test(e.message));
  assert.equal(await copyChanges(x, new SqliteDataStore(), { verify: true }), 5);
});

test("a store that is exchanged: changes wait and go to the new one, reading goes on, the old one is closed when it is free", async () => {
  let closed = 0;
  class Slow extends SqliteDataStore { async close() { closed++; await super.close(); } }
  const a = new Slow(), b = new Slow(), s = new SwitchableStore(a), c = s.collection<{ id: string; n: number }>("c");
  await c.insert({ id: "1", n: 1 });
  await s.hold();
  const waiting = [c.updateWhere("1", {}, { inc: { n: 1 } }), s.batch([{ op: "insert", collection: "c", doc: { id: "2", n: 2 } }]), s.setIndexes("c", "g", [{ fields: ["n"] }])];
  await new Promise((ok) => setTimeout(ok, 20));
  assert.equal((await c.get("1"))!.n, 1, "reading goes on, and nothing has changed");
  assert.equal(await copyAll(a, b), 1);
  const scan = s.scan("c")[Symbol.asyncIterator]();
  await scan.next();
  s.use(b);
  await Promise.all(waiting);
  assert.deepEqual([(await c.get("1"))!.n, await c.count(), closed], [2, 2, 0]);
  assert.equal((await a.collection<{ id: string; n: number }>("c").get("1"))!.n, 1, "the old one stays as it was");
  await scan.return?.();
  assert.equal(closed, 1);
  await s.drop("c");
  assert.equal(await c.count(), 0, "a collection that was dropped can be used again");
});
test("changes that are going on are waited for, and those that wait too long fail", async () => {
  let finish!: () => void, done = false;
  class Slow extends SqliteDataStore { override async batch() { await new Promise<void>((ok) => { finish = ok; }); done = true; return []; } }
  const s = new SwitchableStore(new Slow(), { maxWaitMs: 30 }), c = s.collection("c");
  const b = s.batch([]);
  const hold = s.hold().then(() => assert.ok(done));
  await assert.rejects(() => c.insert({ id: "1" }), (e) => e instanceof StoreBusyError && e.statusCode === 503);
  finish();
  await Promise.all([b, hold]);
  const w = c.insert({ id: "2" });
  s.release();
  await w;
  assert.equal(await c.count(), 1);
});
