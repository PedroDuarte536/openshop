import assert from "node:assert/strict";
import { test } from "node:test";
import { PostgresDataStore } from "@openshop/db-postgres/store";
import { checkStore } from "../src/check.ts";

const url = process.env.POSTGRES_URL;
test("PostgreSQL does everything a database has to", { skip: url ? false : "set POSTGRES_URL to run" }, async (t) => {
  const schema = `openshop_test_${Date.now()}`, stores = [1, 2, 3].map(() => new PostgresDataStore(url!, schema));
  try {
    await t.test("several servers can start on an empty database at the same moment", async () => {
      await Promise.all(stores.map((s, i) => s.collection("same").insert({ id: `s${i}` })));
      assert.equal(await stores[0].collection("same").count(), 3);
    });
    await checkStore(stores[0], (what, run) => t.test(what, run));
    await t.test("a table another server dropped is made again", async () => {
      await stores[1].drop("same");
      assert.equal(await stores[0].collection("same").count(), 0);
      await stores[1].drop("same");
      await stores[0].batch([{ op: "insert", collection: "same", doc: { id: "x" } }]);
      assert.equal(await stores[1].collection("same").count(), 1);
    });
    await t.test("characters PostgreSQL can't store don't break anything", async () => {
      const c = stores[0].collection<{ id: string; a?: unknown }>("odd");
      await c.insert({ id: "1", a: { "k\0": "x\0y\ud800" } });
      assert.deepEqual(await c.get("1"), { id: "1", a: { "k\uFFFD": "x\uFFFDy\uFFFD" } });
      assert.equal(await c.get("\0"), null);
      assert.deepEqual(await c.find({ a: "\0" }), []);
    });
    await t.test("batches that wait for each other are done again", async () => {
      const c = stores[0].collection<{ id: string; n: number }>("dead");
      for (const id of ["a", "b"]) await c.insert({ id, n: 0 });
      const both = (x: string, y: string) => stores[Math.floor(Math.random() * 3)].batch([x, y].map((id) => ({ op: "updateWhere" as const, collection: "dead", id, where: {}, change: { inc: { n: 1 } } })));
      await Promise.all(Array.from({ length: 60 }, (_, i) => (i % 2 ? both("a", "b") : both("b", "a"))));
      assert.deepEqual((await c.find({}, { sort: { id: 1 } })).map((d) => d.n), [60, 60]);
    });
  } finally {
    for (const n of await stores[0].collections()) await stores[0].drop(n);
    await stores[0].query("x", `DROP SCHEMA ${stores[0].schema} CASCADE`);
    for (const s of stores) await s.close();
  }
});
test("PostgreSQL connects when it is first used: making and closing a store needs no server", async () => {
  const store = new PostgresDataStore("postgres://127.0.0.1:9/none");
  store.collection("products");
  await assert.rejects(() => store.collection("products").count());
  await store.close();
});
