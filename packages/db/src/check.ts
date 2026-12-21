// What every database has to do, step by step. The tests run it, and so does a shop before it moves to another database.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { BatchError, DuplicateKeyError, type DataStore, type Filter } from "./types.ts";

type Product = { id: string; name: string; price: number; active: boolean; category: string | null };
/** The names of the collections it makes start with this. */
export const CHECK_PREFIX = "os_check_";

/** Runs every check in collections of its own, and removes them. Throws at the first thing that is wrong. `step`: for tests, which report each one. */
export async function checkStore(store: DataStore, step: (what: string, run: () => Promise<void>) => Promise<unknown> = (_w, run) => run()): Promise<void> {
  const prefix = `${CHECK_PREFIX}${randomBytes(4).toString("hex")}_`, used = new Set<string>();
  const name = (n: string) => { used.add(prefix + n); return prefix + n; };
  try { await steps(store, step, name); }
  finally { for (const n of used) await store.drop(n).catch(() => undefined); }
}

async function steps(store: DataStore, step: (what: string, run: () => Promise<void>) => Promise<unknown>, name: (n: string) => string) {
  const products = store.collection<Product>(name("products"));

  await step("insert generates id and get returns the doc", async () => {
    const p = await products.insert({ name: "Mug", price: 10, active: true, category: "home" });
    assert.ok(p.id);
    assert.deepEqual(await products.get(p.id), p);
    assert.equal(await products.get("missing"), null);
  });

  await step("find with equality, operators, sort, paging", async () => {
    await products.insert({ name: "Shirt", price: 25, active: true, category: "clothes" });
    await products.insert({ name: "Hat", price: 15, active: false, category: "clothes" });
    assert.equal((await products.find({ category: "clothes" })).length, 2);
    assert.equal((await products.find({ active: true })).length, 2);
    assert.deepEqual((await products.find({ price: { $gte: 15, $lt: 25 } })).map((p) => p.name).sort(), ["Hat"]);
    assert.deepEqual((await products.find({ name: { $in: ["Mug", "Hat"] } }, { sort: { price: -1 } })).map((p) => p.name), ["Hat", "Mug"]);
    assert.equal((await products.find({}, { sort: { price: 1 }, limit: 1, skip: 1 }))[0].name, "Hat");
    assert.equal(await products.count({ category: "clothes" }), 2);
  });

  await step("update merges, delete removes", async () => {
    const p = await products.insert({ name: "Pen", price: 2, active: true, category: null });
    const u = await products.update(p.id, { price: 3 });
    assert.equal(u?.price, 3);
    assert.equal(u?.name, "Pen");
    assert.equal(await products.update("missing", { price: 1 }), null);
    assert.equal(await products.delete(p.id), true);
    assert.equal(await products.delete(p.id), false);
  });

  await step("update replaces nested objects (no deep merge) and never loses a concurrent updateWhere", async () => {
    type Item = { id: string; name: string; stock: number; attrs?: Record<string, string> };
    const items = store.collection<Item>(name("items"));
    const it = await items.insert({ name: "A", stock: 100, attrs: { color: "blue", size: "m" } });
    const u = await items.update(it.id, { attrs: { color: "red" } });
    assert.deepEqual(u?.attrs, { color: "red" }, "the nested object is replaced, like Mongo $set");
    assert.equal(u?.stock, 100, "other fields are kept");
    // A product edit racing a checkout's atomic decrement: every decrement must survive.
    for (let i = 0; i < 50; i++) {
      await Promise.all([items.update(it.id, { name: `A${i}` }), items.updateWhere(it.id, { stock: { $gte: 1 } }, { inc: { stock: -1 } })]);
    }
    const after = (await items.get(it.id))!;
    assert.equal(after.stock, 50, "no decrement was overwritten by a concurrent update");
    assert.equal(after.name, "A49");
    await assert.rejects(() => items.update(it.id, { "a') OR 1=1 --": 1 } as never));
  });

  await step("deleteWhere removes only matching documents and refuses an empty filter", async () => {
    const events = store.collection<{ id: string; at: string; kind: string }>(name("events"));
    for (const [id, at, kind] of [["e1", "2026-01-01", "a"], ["e2", "2026-02-01", "a"], ["e3", "2026-03-01", "b"]]) await events.insert({ id, at, kind });
    assert.equal(await events.deleteWhere({ at: { $lt: "2026-02-15" }, kind: "a" }), 2);
    assert.deepEqual((await events.find({})).map((e) => e.id), ["e3"]);
    assert.equal(await events.deleteWhere({ kind: "zzz" }), 0);
    await assert.rejects(() => events.deleteWhere({}));
    await assert.rejects(() => events.deleteWhere({ "a') OR 1=1 --": 1 }));
  });

  await step("rejects unsafe collection and field names", async () => {
    assert.throws(() => store.collection("x; DROP TABLE y"));
    await assert.rejects(() => products.find({ "a') OR 1=1 --": 1 }));
  });

  type Counter = { id: string; used: number; total?: number; state?: string; tag?: string | null };
  const counters = store.collection<Counter>(name("counters"));

  await step("insert with an existing id throws DuplicateKeyError", async () => {
    await counters.insert({ id: "dup-1", used: 0 });
    await assert.rejects(() => counters.insert({ id: "dup-1", used: 5 }), DuplicateKeyError);
    assert.equal((await counters.get("dup-1"))?.used, 0);
  });

  await step("updateWhere applies set and inc only when the guard matches", async () => {
    await counters.insert({ id: "c-1", used: 2, state: "used" });
    const u = await counters.updateWhere("c-1", { used: { $lt: 3 } }, { inc: { used: 1, total: 250 }, set: { state: "more", tag: null } });
    assert.equal(u?.used, 3);
    assert.equal(u?.total, 250, "missing numeric fields count from 0");
    assert.equal(u?.state, "more");
    assert.equal(u?.tag, null);
    assert.equal(await counters.updateWhere("c-1", { used: { $lt: 3 } }, { inc: { used: 1 } }), null, "guard no longer matches");
    assert.equal((await counters.get("c-1"))?.used, 3, "a failed guard changes nothing");
    assert.equal(await counters.updateWhere("missing", {}, { inc: { used: 1 } }), null);
    const dec = await counters.updateWhere("c-1", { state: "more" }, { inc: { used: -3 } });
    assert.equal(dec?.used, 0);
  });

  await step("updateWhere is atomic: 50 concurrent single-use claims succeed exactly once", async () => {
    await counters.insert({ id: "single", used: 0 });
    const results = await Promise.all(Array.from({ length: 50 }, () => counters.updateWhere("single", { used: { $lt: 1 } }, { inc: { used: 1 } })));
    assert.equal(results.filter(Boolean).length, 1);
    assert.equal((await counters.get("single"))?.used, 1);
  });

  await step("updateWhere rejects unsafe or nested field names", async () => {
    await assert.rejects(() => counters.updateWhere("c-1", {}, { inc: { "a') OR 1=1 --": 1 } }));
    await assert.rejects(() => counters.updateWhere("c-1", {}, { set: { "a.b": 1 } as never }));
    await assert.rejects(() => counters.updateWhere("c-1", {}, { inc: { used: Number.NaN } }));
  });

  type Row = { id: string; order?: string | null; status?: string; n?: number };
  const rows = store.collection<Row>(name("rows")), other = store.collection<Row>(name("other"));

  await step("a batch applies every step or none", async () => {
    await rows.insert({ id: "a", n: 1 });
    await rows.insert({ id: "gone", n: 1 });
    const out = await store.batch([
      { op: "insert", collection: name("other"), doc: { id: "x", n: 1 } },
      { op: "update", collection: name("rows"), id: "a", patch: { status: "s" } },
      { op: "updateWhere", collection: name("rows"), id: "a", where: { n: { $gte: 1 } }, change: { inc: { n: -1 } } },
      { op: "delete", collection: name("rows"), id: "gone" },
    ]);
    assert.deepEqual(out.map((d) => d && d.id), ["x", "a", "a", null]);
    assert.deepEqual(await rows.get("a"), { id: "a", status: "s", n: 0 });
    assert.equal(await rows.get("gone"), null);
    // The third step can't match any more: the first two are undone, and so is a delete.
    await assert.rejects(() => store.batch([
      { op: "insert", collection: name("other"), doc: { id: "y", n: 1 } },
      { op: "update", collection: name("rows"), id: "a", patch: { status: "changed" } },
      { op: "delete", collection: name("other"), id: "x" },
      { op: "updateWhere", collection: name("rows"), id: "a", where: { n: { $gte: 1 } }, change: { inc: { n: -1 } } },
    ]), (e) => e instanceof BatchError && e.index === 3);
    assert.equal(await other.get("y"), null);
    assert.equal((await rows.get("a"))?.status, "s");
    assert.ok(await other.get("x"));
    await assert.rejects(() => store.batch([{ op: "update", collection: name("rows"), id: "a", patch: { n: 9 } }, { op: "insert", collection: name("other"), doc: { id: "x" } }]), DuplicateKeyError);
    assert.equal((await rows.get("a"))?.n, 0);
    await assert.rejects(() => store.batch([{ op: "insert", collection: "x; DROP", doc: {} }]));
  });

  await step("concurrent batches and single writes don't mix", async () => {
    await rows.insert({ id: "stock", n: 20 });
    const r = await Promise.allSettled(Array.from({ length: 40 }, (_, i) => store.batch([
      { op: "updateWhere", collection: name("rows"), id: "stock", where: { n: { $gte: 1 } }, change: { inc: { n: -1 } } }, { op: "insert", collection: name("other"), doc: { id: `res-${i}`, status: "reserved" } },
    ])));
    assert.equal(r.filter((x) => x.status === "fulfilled").length, 20);
    assert.equal((await rows.get("stock"))?.n, 0);
    assert.equal(await other.count({ status: "reserved" }), 20, "one reservation for every unit taken");
  });

  await step("unique indexes: no two documents with the same values; documents without them don't count", async () => {
    await store.setIndexes(name("rows"), "g", [{ fields: ["order"], unique: true }, { fields: ["status", "n"] }]);
    await rows.insert({ id: "u1", order: "o1" });
    await assert.rejects(() => rows.insert({ id: "u2", order: "o1" }), (e) => e instanceof DuplicateKeyError && !e.duplicateId);
    await rows.insert({ id: "u3", order: null });
    await rows.insert({ id: "u4", order: null });
    await assert.rejects(() => rows.update("u3", { order: "o1" }), DuplicateKeyError);
    await assert.rejects(() => rows.updateWhere("u3", {}, { set: { order: "o1" } }), DuplicateKeyError);
    await assert.rejects(() => rows.insert({ id: "u1" }), (e) => e instanceof DuplicateKeyError && e.duplicateId);
    // Another group's change leaves this one alone; the same group without the rule drops it.
    await store.setIndexes(name("rows"), "h", [{ fields: ["order"] }]);
    await store.setIndexes(name("rows"), "h", []);
    await assert.rejects(() => rows.insert({ id: "u2", order: "o1" }), DuplicateKeyError);
    await store.setIndexes(name("rows"), "g", [{ fields: ["status", "n"] }]);
    await rows.insert({ id: "u2", order: "o1" });
    await assert.rejects(() => store.setIndexes(name("rows"), "g", [{ fields: ["order"], unique: true }]), DuplicateKeyError, "existing duplicates are reported, not ignored");
    await assert.rejects(() => store.setIndexes(name("rows"), "g", [{ fields: ["a') --"] }]));
  });

  await step("drop removes a collection; using it again starts empty", async () => {
    await store.drop(name("other"));
    assert.equal(await store.collection(name("other")).count(), 0);
    await store.drop(name("never_existed"));
  });

  await step("a missing field counts as null", async () => {
    const c = store.collection<{ id: string; a?: unknown }>(name("nulls"));
    for (const [id, a] of [["1", "x"], ["2", null], ["3", undefined], ["4", "y"], ["5", 7]] as const) await c.insert({ id, a });
    const ids = async (f: Filter) => (await c.find(f, { sort: { id: 1 } })).map((d) => d.id).join("");
    assert.deepEqual([await ids({ a: null }), await ids({ a: { $eq: null } }), await ids({ a: { $ne: null } }), await ids({ a: { $ne: "x" } }), await ids({ a: { $in: ["x", null] } }), await ids({ a: { $in: [] } }), await ids({ a: { $gt: 1, $lt: 9 } }), await ids({ id: { $ne: "1" }, a: "x" })], ["23", "23", "145", "45", "123", "", "5", ""]);
    assert.equal("a" in (await c.get("3"))!, false, "undefined isn't stored");
    assert.deepEqual((await c.update("1", { a: undefined })), { id: "1" }, "and undefined in an update removes the field");
    assert.deepEqual(await c.find({}, { limit: 0 }), []);
  });

  await step("documents come back exactly as they were, with their fields in the same order", async () => {
    const c = store.collection(name("shapes"));
    const doc = { zulu: 1, alpha: { y: [1, "2", null, { deep: true }], b: "" }, text: "Zoë 🌍 \" \\ \n ' $ %", big: 9007199254740991, small: 0.1 + 0.2, minus: -12.5, yes: true, no: false, nothing: null, list: [], object: {}, "with.dot": { "$a b": 1 } }, id = "shape-ü/1";
    await c.insert({ ...doc, id });
    const text = (d: unknown) => JSON.stringify(d);
    assert.equal(text(await c.get(id)), text({ ...doc, id }));
    await c.update(id, { alpha: 2, last: [3] });
    await c.updateWhere(id, { zulu: 1 }, { inc: { minus: 0.5, big: -1 }, set: { zulu: 5 } });
    assert.equal(text(await c.get(id)), text({ ...doc, zulu: 5, alpha: 2, minus: -12, big: 9007199254740990, last: [3], id }));
  });

  await step("sorting: nothing, then numbers by size, then text by its bytes; equal values keep their order page by page", async () => {
    const c = store.collection<{ id: string; v?: unknown; n: number }>(name("sorted"));
    const values = [3, "b", undefined, -1.5, "B", 20, "ä", null, 0, "a", 1e21, -300, "10", 0.001];
    for (const [n, v] of values.entries()) await c.insert({ id: `s${String(n).padStart(2, "0")}`, v, n });
    const up = (await c.find({}, { sort: { v: 1, id: 1 } })).map((d) => d.v ?? null), down = (await c.find({}, { sort: { v: -1, id: 1 } })).map((d) => d.v ?? null);
    assert.deepEqual(up, [null, null, -300, -1.5, 0, 0.001, 3, 20, 1e21, "10", "B", "a", "b", "ä"]);
    assert.deepEqual(down, [...up].reverse());
    const seen: string[] = [];
    for (let skip = 0; skip < 14; skip += 4) seen.push(...(await c.find({}, { sort: { v: 1, id: 1 }, skip, limit: 4 })).map((d) => d.id));
    assert.equal(new Set(seen).size, 14);
    assert.deepEqual((await c.find({ v: { $gte: -1.5, $lt: 20 } }, { sort: { v: 1 } })).map((d) => d.v), [-1.5, 0, 0.001, 3]);
    assert.deepEqual((await c.find({ v: { $gt: "B", $lte: "b" } }, { sort: { v: 1 } })).map((d) => d.v), ["a", "b"]);
  });

  await step("long texts can be indexed, found and kept apart", async () => {
    const c = store.collection<{ id: string; t: string }>(name("long")), long = "Zoë ".repeat(3000);
    await store.setIndexes(name("long"), "g", [{ fields: ["t"], unique: true }]);
    await c.insert({ id: "1", t: long });
    await c.insert({ id: "2", t: `${long}!` });
    assert.deepEqual((await c.find({ t: `${long}!` })).map((d) => d.id), ["2"]);
    await assert.rejects(() => c.insert({ id: "3", t: long }), DuplicateKeyError);
  });

  await step("copying: the list of collections, every document in order, and writing whole documents", async () => {
    const from = name("copy_from"), to = name(`copy_to_${"x".repeat(70)}`), c = store.collection(from);
    const order = Array.from({ length: 25 }, (_, i) => `k${(i * 7) % 25}`);
    for (const [n, id] of order.entries()) await c.insert({ id, n, old: 1 });
    await c.update("k0", { n: 100 });
    for await (const page of store.scan(from, 10)) { assert.ok(page.length <= 10); await store.load(to, page); }
    const copy = store.collection(to);
    assert.deepEqual(await copy.get("k7"), { id: "k7", n: 1, old: 1 });
    assert.equal(await copy.count(), 25);
    await store.load(to, [{ id: "k7", n: 50 }, { id: "new", n: 51 }]);
    assert.deepEqual([await copy.get("k7"), await copy.count()], [{ id: "k7", n: 50 }, 26], "replaced as a whole, not merged");
    await store.load(to, []);
    const all = await store.collections();
    assert.ok(all.includes(from) && all.includes(to), "also those with long names");
    for await (const _ of store.scan(name("never"))) assert.fail("nothing to read");
    // Pages by id, as a comparison of two databases reads them.
    const ids: string[] = [];
    for (let last = ""; ;) { const p = await copy.find({ id: { $gt: last } }, { sort: { id: 1 }, limit: 10 }); ids.push(...p.map((d) => d.id)); if (p.length < 10) break; last = p.at(-1)!.id; }
    assert.deepEqual(ids, [...order, "new"].sort());
  });
}
