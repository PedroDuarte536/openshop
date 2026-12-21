// An empty database for a test. In memory by default; `TEST_DB=postgres POSTGRES_URL=… npm test` runs everything on
// PostgreSQL instead, each database in a schema of its own, and `TEST_DB=mongo MONGO_URL=…` on MongoDB.
import { after } from "node:test";
import { MongoDataStore } from "@openshop/db-mongo/store";
import { PostgresDataStore } from "@openshop/db-postgres/store";
import { SqliteDataStore } from "@openshop/db-sqlite/store";
import type { Collection, DataStore, Doc } from "@openshop/db";

// Read now: some tests change the environment.
const { POSTGRES_URL: PG = "", MONGO_URL: MONGO = "", TEST_DB: kind = "sqlite" } = process.env, cleanup: (() => Promise<unknown>)[] = [];
let n = 0;
if (kind !== "sqlite") after(async () => { for (const c of cleanup) await c().catch(() => undefined); });

export function memoryStore(): DataStore {
  const name = `os_test_${process.pid}_${n++}`;
  if (kind === "postgres") {
    const make = () => new PostgresDataStore(PG, name);
    // The test closes its own connections, so another one tidies up.
    cleanup.push(async () => { const s = make(); await s.query("x", `DROP SCHEMA ${s.schema} CASCADE`); await s.close(); });
    return make();
  }
  if (kind === "mongo") {
    const s = new MongoDataStore(MONGO, name);
    // An open client keeps the process from ending.
    cleanup.push(async () => { for (const c of await s.collections()) await s.drop(c); await s.close(); });
    return s;
  }
  return new SqliteDataStore(":memory:");
}

/** The same store, but `instead` may answer for any method of a collection; what it returns `undefined` for goes on as usual. */
export function intercepted(store: DataStore, instead: (collection: string, method: string) => Promise<unknown> | undefined): DataStore {
  return new Proxy(store, {
    get(target, prop) {
      if (prop !== "collection") { const v = Reflect.get(target, prop); return typeof v === "function" ? v.bind(target) : v; }
      return <T extends Doc>(name: string): Collection<T> => new Proxy(target.collection<T>(name), {
        get(col, method) { const v = Reflect.get(col, method); return typeof v === "function" ? (...args: unknown[]) => instead(name, String(method)) ?? v.apply(col, args) : v; },
      });
    },
  });
}
