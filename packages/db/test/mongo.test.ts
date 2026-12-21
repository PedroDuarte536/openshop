import assert from "node:assert/strict";
import { test } from "node:test";
import { MongoDataStore } from "@openshop/db-mongo/store";
import { checkStore } from "../src/check.ts";
import { pretendMongo } from "./pretend-mongo.ts";

test("MongoDB does everything a database has to", { skip: process.env.MONGO_URL ? false : "set MONGO_URL to run" }, async (t) => {
  const store = new MongoDataStore(process.env.MONGO_URL!, `openshop_test_${Date.now()}`);
  try { await checkStore(store, (what, run) => t.test(what, run)); } finally { await store.close(); }
});

// Without a server: the adapter and the real driver against a stand-in that speaks MongoDB's protocol (see pretend-mongo.ts).
for (const replicaSet of [false, true]) test(`the MongoDB adapter does everything a database has to (stand-in ${replicaSet ? "with" : "without"} transactions)`, async (t) => {
  const server = await pretendMongo({ replicaSet }), store = new MongoDataStore(server.url);
  try {
    await checkStore(store, (what, run) => t.test(what, run));
    assert.deepEqual(await store.collections(), []);
  } finally { await store.close(); await server.close(); }
});

test("MongoDB connects when it is first used: making and closing a store needs no server", async () => {
  const store = new MongoDataStore("mongodb://127.0.0.1:9/none", "openshop_lazy");
  store.collection("products");
  await store.close();
});
