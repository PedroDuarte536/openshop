import { test } from "node:test";
import { SqliteDataStore } from "@openshop/db-sqlite/store";
import { checkStore } from "../src/check.ts";

test("SQLite does everything a database has to", async (t) => {
  const store = new SqliteDataStore(":memory:");
  await checkStore(store, (what, run) => t.test(what, run));
  await store.close();
});
