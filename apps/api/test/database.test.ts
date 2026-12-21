// The shop moves from one database to another while it is open: nothing is lost, every server goes along, and whatever
// goes wrong leaves it where it was. With POSTGRES_URL, also to and from a real PostgreSQL.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { MongoDataStore } from "@openshop/db-mongo/store";
import { PostgresDataStore } from "@openshop/db-postgres/store";
import { SqliteDataStore } from "@openshop/db-sqlite/store";
import type { DataStore } from "@openshop/db";
import { copyAll } from "@openshop/db/copy";
import { pretendMongo } from "../../../packages/db/test/pretend-mongo.ts";
import { buildApp } from "../src/app.ts";
import { ensureAdmin } from "../src/auth.ts";
import { ConfigError } from "../src/config.ts";
import { createDatabase, type Found } from "../src/database/database.ts";
import { getSettings } from "../src/settings.ts";
import { openDb, type Db } from "../src/types.ts";
import { addonFiles, b64, zip } from "./addon-helpers.ts";

const PG = process.env.POSTGRES_URL, OWNER = "owner@test.io", PW = "a-good-password-1";
const cleanup: (() => unknown)[] = [];
after(async () => { for (const c of cleanup.reverse()) await c(); });
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const timing = { pollMs: 30, freshMs: 150, presenceMs: 100, goneMs: 1500, answerMs: 5000, fewChanges: 20 };

/** A shop that has its files in a folder of its own. `server()` starts (another) server of it. */
function shop(env: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), "db-move-")), dir = join(root, "addons");
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  async function server(o: { env?: Record<string, string>; key?: string; timing?: object } = {}) {
    const addons = { dir, developerMode: false, npm: { blocked: [], audit: "off" as const }, secrets: { key: o.key ?? "a-test-key-that-is-long-enough", file: "unused" } };
    const database = createDatabase(addons, { env: { DB_PATH: join(root, "shop.db"), ...env, ...o.env }, timing: { ...timing, ...o.timing } });
    const store = await database.open();
    await ensureAdmin(openDb(store), OWNER, PW);
    const app = buildApp(store, { authSecret: "s", addons, database });
    let token = "";
    const api = async (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) => {
      token ||= (await app.inject({ method: "POST", url: "/api/auth/login", payload: { email: OWNER, password: PW } })).json().token;
      return app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } });
    };
    let stopped = false;
    const stop = async () => { if (stopped) return; stopped = true; await app.close(); await database.close(); await store.close(); };
    cleanup.push(stop);
    const ended = async () => { for (;;) { const m = (await api("GET", "/api/database")).json().move; if (m?.endedAt || m?.state === "failed") return m; await sleep(20); } };
    return { app, api, database, store, db: openDb(store), stop, ended };
  }
  return { root, dir, server, controls: join(dir, ".database") };
}
async function fill(db: Db, products = 300) {
  for (let i = 0; i < products; i++) await db.products.insert({ id: `p${i}`, name: `Product ${i}`, price: i / 10, stock: 1000, active: true });
  await getSettings(db);
  await db.settings.update("shop", { name: "Maison Dune" });
}
async function all(s: DataStore) {
  const out: Record<string, unknown[]> = {};
  for (const n of (await s.collections()).filter((x) => !x.startsWith("os_") && x !== "locks")) { const d = await s.collection(n).find({}, { sort: { id: 1 } }); if (d.length) out[n] = d; }
  return out;
}

// ---------------------------------------------------------------- where to
let n = 0;
const mongo = await pretendMongo({ replicaSet: true });
cleanup.push(() => mongo.close());
const targets: Record<string, (root: string) => { target: { driver: string; values: object; secrets?: Record<string, string> }; open: () => DataStore; secret?: string }> = {
  "openshop.sqlite": (root) => ({ target: { driver: "openshop.sqlite", values: { file: "second.db" } }, open: () => new SqliteDataStore(join(root, "second.db")) }),
  "openshop.mongo": () => { const database = `move${n++}`; return { target: { driver: "openshop.mongo", values: { database }, secrets: { url: mongo.url } }, open: () => new MongoDataStore(mongo.url, database), secret: mongo.url }; },
  ...(PG ? { "openshop.postgres": () => { const schema = `move_${process.pid}_${n++}`; cleanup.push(async () => { const s = new PostgresDataStore(PG, schema); await s.query("x", `DROP SCHEMA IF EXISTS ${schema} CASCADE`); await s.close(); }); return { target: { driver: "openshop.postgres", values: { schema }, secrets: { url: PG } }, open: () => new PostgresDataStore(PG, schema), secret: PG }; } } : {}),
};

for (const [driver, make] of Object.entries(targets)) test(`moving to ${driver} with two servers, while both of them change things: nothing is lost, and both go along`, async () => {
  const s = shop(), a = await s.server(), b = await s.server(), to = make(s.root);
  await fill(a.db);
  assert.deepEqual((({ current, move, servers }) => ({ fromEnvironment: current.fromEnvironment, driver: current.driver, move, servers }))((await a.api("GET", "/api/database")).json()), { fromEnvironment: true, driver: "openshop.sqlite", move: null, servers: 2 });

  const checked = await a.api("POST", "/api/database/check", to.target);
  assert.deepEqual(checked.json().found, { kind: "empty" }, checked.body);

  // Both servers sell, add and remove the whole time. What they were told has happened has to be there in the end.
  let going = true, longest = 0;
  const told = { sold: 0, added: [] as string[], removed: [] as string[] };
  const busy = [a, b].flatMap((x, k) => [0, 1, 2].map(async (w) => {
    for (let i = 0; going; i++) {
      const id = `n-${k}-${w}-${i}`, t = Date.now();
      if (await x.db.products.updateWhere("p7", { stock: { $gte: 1 } }, { inc: { stock: -1 } })) told.sold++;
      await x.store.batch([{ op: "insert", collection: "products", doc: { id, name: id, price: 1, stock: 0, active: false } }, { op: "updateWhere", collection: "products", id: "p8", where: {}, change: { inc: { stock: 1 } } }]);
      told.added.push(id);
      if (i % 3 === 0) { await x.db.products.delete(id); told.removed.push(id); }
      longest = Math.max(longest, Date.now() - t);
      await sleep(30);
    }
  }));
  // Both servers ask at the same moment: one move starts, the other is refused. Refused as "busy" while the first move
  // runs, or as "same_database" when a quick machine has finished it while the second request was still trying the
  // target out. Either way only one move happens, which what follows checks.
  const asked = await Promise.all([a, b].map((x) => x.api("POST", "/api/database/move", to.target)));
  const started = asked.find((r) => r.statusCode === 202), refused = asked.find((r) => r !== started);
  assert.ok(started, asked.map((r) => r.body).join(" | "));
  assert.ok(["busy", "same_database"].includes(refused?.json().code), refused?.body);
  const m = await a.ended();
  assert.deepEqual([m.state, m.error], ["done", null]);
  await sleep(300);
  going = false;
  await Promise.all(busy);
  assert.ok(longest < 4000, `changes waited ${longest} ms at most`);

  for (const x of [a, b]) {
    const v = (await x.api("GET", "/api/database")).json();
    assert.deepEqual([v.current.driver, v.current.fromEnvironment, v.servers], [driver, false, 2]);
    assert.ok(!to.secret || !JSON.stringify(v).includes(to.secret), "the connection string never comes back");
  }
  const target = to.open(), products = target.collection<{ id: string; stock: number; price: number }>("products");
  assert.equal((await products.get("p7"))!.stock, 1000 - told.sold);
  assert.equal((await products.get("p8"))!.stock, 1000 + told.added.length);
  const now = new Set((await products.find({})).map((p) => p.id)), removed = new Set(told.removed);
  assert.deepEqual(told.added.filter((id) => now.has(id) === removed.has(id)), [], "every one that was added and not removed is there");
  assert.equal(now.size, 300 + told.added.length - told.removed.length);
  // The addons' indexes are there: the shop's own at least.
  assert.equal((await a.db.settings.get("shop"))!.name, "Maison Dune");
  assert.deepEqual((await a.api("GET", "/api/audit?entity=database")).json().items.map((x: { action: string }) => x.action), ["move", "move-start"]);
  assert.ok(!readFileSync(join(s.controls, "current.json"), "utf8").includes(to.secret ?? "§"));
  await target.close();

  // From now on it starts there, whatever the environment says; and not by accident with the old one.
  await a.stop(); await b.stop();
  const c = await s.server();
  assert.equal((await c.api("GET", "/api/database")).json().current.driver, driver);
  assert.equal(await c.db.products.count(), now.size);
  await c.stop();
  const elsewhere = createDatabase({ dir: join(s.root, "other"), developerMode: false, secrets: { file: "unused" } }, { env: { DB_PATH: join(s.root, "shop.db") } });
  await assert.rejects(() => elsewhere.open(), (e) => e instanceof ConfigError && /moved from this database/.test(e.message));

  // And back: into the file it came from, which still has the shop of that day in it.
  const d = await s.server(), back = { driver: "openshop.sqlite", values: { file: "shop.db" } };
  const found = (await d.api("POST", "/api/database/check", back)).json().found as Found;
  assert.deepEqual([found.kind, found.name, typeof found.movedAt], ["shop", "Maison Dune", "string"]);
  assert.equal((await d.api("POST", "/api/database/move", back)).json().code, "has_shop");
  const before = await all(d.store);
  assert.equal((await d.api("POST", "/api/database/move", { ...back, replace: true })).statusCode, 202);
  assert.equal((await d.ended()).state, "done");
  const { audit_log: _a, activity: _b, ...rest } = await all(d.store), { audit_log: _c, activity: _d, ...was } = before;
  assert.deepEqual(rest, was);
  await d.stop();
  const old = new SqliteDataStore(join(s.root, "shop.db"));
  assert.equal((await old.collections()).includes("os_state"), false, "it is in use again");
  await old.close();
});

test("what can't be used is refused with the reason, and nothing changes", async () => {
  const s = shop(), a = await s.server();
  await fill(a.db, 3);
  const check = async (driver: string, values: object, secrets?: object) => { const r = await a.api("POST", "/api/database/check", { driver, values, ...(secrets ? { secrets } : {}) }); return r.json() as { code: string; error: string; fields?: { field: string }[] }; };
  assert.deepEqual([(await check("openshop.sqlite", { file: "shop.db" })).code, (await check("nobody.nothing", {})).code], ["same_database", "not_found"]);
  assert.match((await check("openshop.sqlite", { file: "../../etc/x.db" })).error, /name of the file/);
  assert.deepEqual((await check("openshop.postgres", { schema: "x" })).fields!.map((f) => f.field), ["url"]);
  assert.deepEqual((await check("openshop.sqlite", { path: "/etc/passwd" })).fields!.map((f) => f.field), ["path"], "only the environment can name a path");
  const pass = ["not", "a", "real", "password"].join("-"); // a made-up value, only to prove it is never echoed back
  const unreachable = await check("openshop.postgres", { schema: "x" }, { url: `postgres://staff:${pass}@127.0.0.1:9/shop` });
  assert.equal(unreachable.code, "cant_open");
  assert.ok(/ECONNREFUSED/.test(unreachable.error) && !unreachable.error.includes(pass), unreachable.error);
  writeFileSync(join(s.root, "text.db"), "this is not a database, but a text that is long enough to be looked at".repeat(20));
  assert.match((await check("openshop.sqlite", { file: "text.db" })).error, /not a database/);
  const other = new SqliteDataStore(join(s.root, "other.db"));
  await other.collection("recipes").insert({ id: "1" });
  await other.close();
  assert.match((await check("openshop.sqlite", { file: "other.db" })).error, /isn't a shop: recipes/);
  assert.equal((await a.api("POST", "/api/database/move", { driver: "openshop.sqlite", values: { file: "other.db" }, replace: true })).json().code, "other_data", "not even when the owner says so");
  assert.equal((await a.api("POST", "/api/database/cancel")).json().code, "no_move");
  assert.deepEqual([existsSync(join(s.controls, "current.json")), existsSync(join(s.controls, "lock")), existsSync(join(s.controls, "move.json"))], [false, false, false]);
});

// A database addon that isn't OpenShop's: a file with a store in it, which can be told to fail.
const driverFiles = (version = "1.0.0", extra = "") => addonFiles({ id: "acme.store", type: "database", name: "Acme Store", version, openshop: "^0.2.4", settings: "settings.json" }, {
  "settings.json": JSON.stringify({ type: "object", properties: { file: { type: "string", title: "File" }, fail: { type: "string", title: "Fail at" }, slow: { type: "integer", title: "Wait" } } }),
  "index.js": `import { SqliteDataStore } from ${JSON.stringify(new URL("../../../official/openshop.sqlite/store.ts", import.meta.url).pathname)};
export default { async open({ settings, dir }) {
  ${extra}
  class Acme extends SqliteDataStore {
    async load(c, docs) {
      if (settings.slow) await new Promise((ok) => setTimeout(ok, settings.slow));
      if (settings.fail === c) throw new Error("the disk of Acme is full");
      if (settings.fail === "forgets" && c === "products") docs = docs.map((d) => ({ ...d, price: 0 }));
      return super.load(c, docs);
    }
  }
  return { store: new Acme(dir + "/" + settings.file), about: "Acme in " + settings.file };
} };`,
});
const install = async (a: { api: (m: "POST", u: string, p: object) => Promise<{ statusCode: number; body: string; json(): any }> }, files: Record<string, string | Buffer>) => a.api("POST", "/api/addons", { zip: b64(zip(files)), accept: ["database"] });

test("a move that fails leaves the shop where it is, and can be tried again", async () => {
  const s = shop(), a = await s.server();
  await fill(a.db, 40);
  assert.equal((await install(a, driverFiles())).statusCode, 201);
  const move = (values: object) => a.api("POST", "/api/database/move", { driver: "acme.store", values });
  for (const [fail, error] of [["products", /disk of Acme is full/], ["forgets", /doesn't become the same/]] as const) {
    assert.equal((await move({ file: "acme.db", fail })).statusCode, 202);
    const m = await a.ended();
    assert.equal(m.state, "failed");
    assert.match(m.error, error);
    assert.equal((await a.api("GET", "/api/database")).json().current.driver, "openshop.sqlite");
    await a.db.products.insert({ id: `after-${fail}`, name: "Still works", price: 1, stock: 1, active: true });
    await a.database.settled();
  }
  // Nobody can start with a copy that wasn't finished.
  const half = createDatabase({ dir: join(s.root, "other"), developerMode: false, secrets: { file: "unused" } }, { env: { DB_PATH: join(s.root, "acme.db") } });
  await assert.rejects(() => half.open(), (e) => e instanceof ConfigError && /never finished/.test(e.message));
  assert.equal((await a.api("POST", "/api/database/check", { driver: "acme.store", values: { file: "acme.db" } })).json().found.kind, "unfinished");
  // Stopped by the owner.
  assert.equal((await move({ file: "acme.db", slow: 60 })).statusCode, 202);
  assert.equal((await a.api("POST", "/api/database/cancel")).statusCode, 200);
  assert.equal((await a.ended()).state, "cancelled");
  await a.database.settled();
  // And now it works.
  assert.equal((await move({ file: "acme.db" })).statusCode, 202);
  assert.equal((await a.ended()).state, "done");
  assert.equal(await a.db.products.count(), 42);
  assert.deepEqual((await a.api("GET", "/api/audit?entity=database")).json().items.map((x: { action: string }) => x.action), ["move", "move-start", "move-cancel", "move-start", "move-fail", "move-start", "move-fail", "move-start"]);

  // The addon is the shop's database now.
  assert.equal((await a.api("GET", "/api/addons/acme.store")).json().status, "on");
  assert.equal((await a.api("DELETE", "/api/addons/acme.store")).json().code, "in_use");
  assert.equal((await a.api("POST", "/api/addons/acme.store/disable")).json().code, "is_database");
  assert.match((await install(a, driverFiles("1.1.0", 'throw new Error("I am broken");'))).json().error, /can't be opened with this version: I am broken/);
  const up = await install(a, driverFiles("1.2.0"));
  assert.match(up.json().notice, /next start/);
  await a.stop();
  const b = await s.server();
  assert.deepEqual([(await b.api("GET", "/api/database")).json().current.driver, await b.db.products.count()], ["acme.store", 42]);
  await b.stop();
  // Files that were changed since don't run, least of all with everything the shop has.
  writeFileSync(join(s.dir, "acme.store", "extra.js"), "// added later");
  await assert.rejects(() => s.server(), /files of Acme Store were changed/);
});

test("the databases that come with OpenShop can't be installed over, and a database can't ask for anything else", async () => {
  const s = shop(), a = await s.server();
  const review = async (man: object) => (await a.api("POST", "/api/addons/review", { zip: b64(zip(addonFiles(man as Record<string, unknown>))) })).json();
  assert.equal((await review({ id: "openshop.sqlite", type: "database" })).code, "included");
  const r = await review({ type: "database", events: ["order.placed"], capabilities: { data: ["orders.read"] } });
  assert.deepEqual(r.issues.map((i: { path: string }) => i.path), ["events", "capabilities"]);
  assert.deepEqual((await review({ type: "database" })).risks.map((x: { id: string }) => x.id), ["database"]);
});

test("every server has to be able to use the new database, and one that stopped doesn't count", async () => {
  const s = shop(), a = await s.server(), b = await s.server({ key: "another-key-that-is-long-enough" }), to = targets["openshop.mongo"](s.root);
  await fill(a.db, 5);
  assert.equal((await a.api("POST", "/api/database/move", to.target)).statusCode, 202);
  const m = await a.ended();
  assert.equal(m.state, "failed");
  assert.match(m.error, /Another server of the shop can't use the new database: .*key/);
  await a.database.settled();
  await b.stop();
  assert.equal((await a.api("POST", "/api/database/move", to.target)).statusCode, 202);
  assert.equal((await a.ended()).state, "done");
});

/** What a server leaves behind that dies in the last part of a move: changes are to wait, and nothing more is heard of it. */
function leaveInTheMiddle(s: ReturnType<typeof shop>) {
  const at = new Date().toISOString();
  writeFileSync(join(s.controls, "lock"), '"dead"');
  writeFileSync(join(s.controls, "move.json"), JSON.stringify({ id: "m1", holder: "dead", by: "x", startedAt: at, endedAt: null, state: "closing", from: { name: "SQLite", about: "x" }, to: { id: "m1", driver: "openshop.sqlite", name: "SQLite", about: "the file second.db", values: { file: "second.db" }, secrets: {}, files: null, since: at, by: "x" }, progress: { pass: 3, collection: null, documents: 0, total: 5, different: 0 }, beat: at, error: null }));
}

test("a server that dies in the last part of a move: the others go on with the old database", async () => {
  const s = shop(), a = await s.server();
  await fill(a.db, 5);
  leaveInTheMiddle(s);
  await sleep(200);
  const t = Date.now();
  const waiting = a.db.products.update("p1", { price: 99 }), starting = s.server();
  assert.equal((await a.db.products.get("p1"))!.price, 0.1, "reading goes on");
  assert.equal((await waiting)!.price, 99);
  assert.ok(Date.now() - t > 800, "it waited");
  const b = await starting;
  assert.ok(Date.now() - t > 800, "and so did a server that started right then");
  await b.stop();
  assert.equal((await a.api("GET", "/api/database")).json().move.state, "failed");
  // And a new move takes over what was left.
  assert.equal((await a.api("POST", "/api/database/move", { driver: "openshop.sqlite", values: { file: "second.db" } })).statusCode, 202);
  assert.equal((await a.ended()).state, "done");
});

test("a server that stops right after the switch was decided: the next one ends it", async () => {
  const s = shop(), a = await s.server();
  await fill(a.db, 5);
  await a.stop();
  // The copy is finished, the decision is made, and which database is in use was never written down.
  const copy = new SqliteDataStore(join(s.root, "second.db")), old = new SqliteDataStore(join(s.root, "shop.db"));
  await copyAll(old, copy);
  await copy.collection("products").insert({ id: "only in the new one" });
  await copy.close(); await old.close();
  leaveInTheMiddle(s);
  writeFileSync(join(s.controls, "decision-m1.json"), '"commit"');
  const b = await s.server();
  assert.equal(await b.db.products.count(), 6);
  assert.equal((await b.api("GET", "/api/database")).json().current.about, "the file second.db");
  assert.equal(existsSync(join(s.controls, "lock")), false);
});

test("changes that wait too long are asked to come again", async () => {
  const s = shop(), a = await s.server({ timing: { maxWaitMs: 200 } });
  const product = await a.api("POST", "/api/products", { name: "Vase", price: 1, stock: 1 });
  leaveInTheMiddle(s);
  await sleep(200);
  const r = await a.app.inject({ method: "POST", url: "/api/shop/orders", payload: { items: [{ productId: product.json().id, qty: 1 }], customer: { name: "A", email: "a@x.io", address: "x" } } });
  assert.deepEqual([r.statusCode, r.json().code, r.headers["retry-after"]], [503, "database_moving", "60"]);
});

test("a server that missed the move completely comes along before it changes anything", async () => {
  // It looks so rarely that it is taken for stopped: like one that was frozen for a while.
  const s = shop(), a = await s.server(), b = await s.server({ timing: { pollMs: 60_000, presenceMs: 60_000, freshMs: 300 } });
  await fill(a.db, 5);
  await sleep(1700);
  assert.equal((await a.api("GET", "/api/database")).json().servers, 1);
  assert.equal((await a.api("POST", "/api/database/move", { driver: "openshop.sqlite", values: { file: "second.db" } })).statusCode, 202);
  assert.equal((await a.ended()).state, "done");
  await b.db.products.insert({ id: "late", name: "Late", price: 1, stock: 1, active: true });
  assert.ok(await a.db.products.get("late"), "it is in the new database");
});

test("starting: a wrong environment and a folder that can't be written to are told", async () => {
  const s = shop();
  await assert.rejects(() => s.server({ env: { POSTGRES_URL: "postgres://x/y", MONGO_URL: "mongodb://x" } }), /both set/);
  await assert.rejects(() => s.server({ env: { POSTGRES_URL: "postgres://127.0.0.1:9/y" } }), /can't be opened \(POSTGRES_URL\)/);
  writeFileSync(join(s.root, "addons"), "a file where the folder should be");
  const a = await s.server();
  assert.equal((await a.api("POST", "/api/database/move", { driver: "openshop.sqlite", values: { file: "second.db" } })).json().code, "not_writable");
  assert.deepEqual(readdirSync(s.root).filter((f) => f.startsWith("second")), []);
});
