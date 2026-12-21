// Which database the shop uses, and moving it to another while it is open. A move copies everything, copies what has
// changed since until little is left, then lets changes wait for a moment, copies the rest, compares both databases, and
// switches every server over. Until that last step the shop is on the old database: whatever goes wrong, it stays there.
import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { withDefaults, type FieldIssue, type Values } from "@openshop/addons";
import type { DataStore } from "@openshop/db";
import { checkStore } from "@openshop/db/check";
import { copyAll, copyChanges, emptyStore } from "@openshop/db/copy";
import { SwitchableStore } from "@openshop/db/switchable";
import { createVault } from "../addons/secrets.ts";
import { AddonError, type AddonConfig } from "../addons/types.ts";
import { audit } from "../audit.ts";
import { CONFIG, ConfigError } from "../config.ts";
import { openDb } from "../types.ts";
import { createDrivers, isIncluded, within, type Driver, type Opened } from "./drivers.ts";
import { shopIndexes } from "./indexes.ts";
import { createFiles, type Choice, type Move } from "./files.ts";

/** In a database itself: the shop has left it, or a copy into it was never finished. It isn't copied. */
const STATE = "os_state";
interface StateDoc { id: "state"; state: "moved" | "unfinished"; at: string; to?: string }
const stateOf = async (s: DataStore) => ((await s.collections()).includes(STATE) ? s.collection<StateDoc & Record<string, unknown>>(STATE).get("state") : null);

/** What the owner wrote: which database, and its settings. */
export interface Target { driver: string; values: unknown; secrets?: Record<string, string> }
export interface Found {
  kind: "empty" | "unfinished" | "shop";
  /** Of a shop that is in it already. */
  name?: string; products?: number; orders?: number; customers?: number; movedAt?: string;
}
const STOPPED = "The server that was moving the shop stopped.";
interface Using { id: string | null; driver: string; name: string; about: string; since: string | null }

export interface DatabaseOptions { env?: Record<string, string | undefined>; timing?: Partial<typeof CONFIG.database> }

export function createDatabase(cfg: Pick<AddonConfig, "dir" | "developerMode" | "secrets">, opts: DatabaseOptions = {}) {
  const env = opts.env ?? process.env, T = { ...CONFIG.database, ...opts.timing };
  const me = randomUUID(), files = createFiles(cfg.dir), vault = createVault(cfg.secrets);
  const dataDir = dirname(resolve(env.DB_PATH ?? "openshop.db")), drivers = createDrivers(cfg, dataDir);
  let live: SwitchableStore, using: Using, closed = false;

  // ---------------------------------------------------------------- opening
  const why = (e: unknown): string => { const x = e as { message?: string; errors?: unknown[]; code?: string }; return x?.message || (x?.errors?.length ? why(x.errors[0]) : x?.code) || String(e); };
  async function settingsOf(c: Choice): Promise<Values> {
    const out: Values = { ...c.values };
    for (const [k, sealed] of Object.entries(c.secrets)) {
      const v = await vault.open(`database.${c.driver}`, k, sealed);
      if (v === null) throw new ConfigError(`The settings of the database in use (${c.name}) can't be opened with this server's key. It needs the same SECRETS_KEY or SECRETS_KEY_FILE as the server they were saved on.`);
      out[k] = v;
    }
    return out;
  }
  async function openChoice(c: Choice): Promise<Opened> {
    const d = await drivers.get(c.driver);
    if (!d) throw new ConfigError(`The shop's database needs the addon ${c.driver}, and it isn't in ${cfg.dir}.`);
    return drivers.open(d, await settingsOf(c), c.files);
  }
  function fromEnvironment(): { driver: string; settings: Values; variable: string } {
    if (env.POSTGRES_URL && env.MONGO_URL) throw new ConfigError("POSTGRES_URL and MONGO_URL are both set. The shop uses one database: remove one of them.");
    if (env.POSTGRES_URL) return { driver: "openshop.postgres", settings: { url: env.POSTGRES_URL }, variable: "POSTGRES_URL" };
    if (env.MONGO_URL) return { driver: "openshop.mongo", settings: { url: env.MONGO_URL }, variable: "MONGO_URL" };
    return { driver: "openshop.sqlite", settings: { path: resolve(env.DB_PATH ?? "openshop.db") }, variable: "DB_PATH" };
  }
  /** The database the shop uses: the one chosen in the backoffice, or the one in the environment. */
  async function open(): Promise<SwitchableStore> {
    const cur = await files.current(), e = cur ? null : fromEnvironment();
    let opened: Opened;
    try { opened = cur ? await openChoice(cur) : await drivers.open((await drivers.get(e!.driver))!, e!.settings, null); }
    catch (x) { throw x instanceof ConfigError ? x : new Error(`The database can't be opened (${cur ? `${cur.name}, chosen in the backoffice` : e!.variable}): ${why(x)}`, { cause: x }); }
    const s = await stateOf(opened.store);
    if (s && env.DATABASE_USE_ANYWAY === "true") { console.warn(`DATABASE_USE_ANYWAY: using ${opened.about}, which the shop had left.`); await opened.store.drop(STATE); }
    else if (s) {
      await opened.store.close();
      throw new ConfigError(s.state === "moved" ? `The shop moved from this database to ${s.to} on ${s.at}. What happened since isn't in it. This server starts with it because ${cfg.dir}/.database/current.json, which says where the shop is, is missing here: put it back. To go on with this old database all the same, start once with DATABASE_USE_ANYWAY=true.`
        : "This database is a copy that was never finished, so the shop can't use it. Start with the one the shop was on.");
    }
    const d = (await drivers.get(cur?.driver ?? e!.driver))!;
    using = cur ? { id: cur.id, driver: cur.driver, name: cur.name, about: cur.about, since: cur.since } : { id: null, driver: d.id, name: d.manifest.name, about: opened.about, since: null };
    if (cur && (env.POSTGRES_URL || env.MONGO_URL)) console.warn(`The database was chosen in the backoffice: ${cur.about}. ${env.POSTGRES_URL ? "POSTGRES_URL" : "MONGO_URL"} isn't used.`);
    live = new SwitchableStore(opened.store, { maxWaitMs: T.maxWaitMs });
    // Only servers that share the folder can move together. One that can't write there still runs.
    try { await files.answer(me, null); } catch (x) { console.warn(`The shop can't be moved to another database from the backoffice: ${why(x)}`); return live; }
    live.beforeWrite = async () => { if (Date.now() - looked > T.freshMs && !moving) await look().catch((x) => console.error("database:", x)); };
    await look();
    // Starting in the last part of a move: whatever it wants to change would have to wait anyway.
    if (live.held) console.log("The shop is being moved to another database. Waiting until that is over…");
    while (live.held) { await new Promise((ok) => setTimeout(ok, T.pollMs)); await look(); }
    timer = setInterval(() => void look().catch((x) => console.error("database:", x)), T.pollMs);
    timer.unref();
    return live;
  }

  // ---------------------------------------------------------------- every server: follow a move
  let timer: NodeJS.Timeout | undefined, looked = 0, shown = 0, looking: Promise<void> | null = null;
  /** The new database of the move that is going on, opened and ready. */
  let prepared: { move: string; opened: Opened | null; error?: string } | null = null, answered = "";
  /** Whether whoever moves it is still at it: its sign of life changes. By this server's own clock. */
  let sign = { beat: "", at: 0 };
  const alive = (m: Move) => { if (m.beat !== sign.beat) sign = { beat: m.beat, at: Date.now() }; return Date.now() - sign.at < T.goneMs; };
  const look = () => (looking ??= follow().finally(() => { looking = null; }));
  async function follow() {
    if (closed) return;
    if (Date.now() - shown > T.presenceMs && !answered) { await files.answer(me, null); shown = Date.now(); }
    // In this order: a move ends by writing which database is in use first.
    const m = await files.move(), cur = await files.current();
    if (!moving) {
      if (cur && cur.id !== using.id) await adopt(cur);
      else if (m && !m.endedAt && m.holder !== me && alive(m)) await takePart(m);
      else if (m?.state === "closing" && !m.endedAt && m.holder !== me) {
        // Nothing has been heard from the server that moves the shop. Either it has got as far as the switch, or it is too late for that now.
        if ((await files.decide(m.id, "abandon")) === "commit") { await files.setCurrent({ ...m.to, since: new Date().toISOString() }); await files.setMove({ ...m, state: "done", endedAt: new Date().toISOString() }); await files.releaseLock(m.holder); await adopt((await files.current())!); }
        else { if (live.held) live.release(); await files.setMove({ ...m, state: "failed", endedAt: new Date().toISOString(), error: STOPPED }); await files.releaseLock(m.holder); }
      } else {
        if (live.held) live.release();
        if (prepared) { await prepared.opened?.store.close().catch(() => undefined); prepared = null; }
        if (answered) { answered = ""; await files.answer(me, null); shown = Date.now(); }
      }
    }
    looked = Date.now();
  }
  async function takePart(m: Move) {
    const say = async (state: "ready" | "held" | "failed", error?: string) => { if (Date.now() - shown > T.presenceMs || answered !== m.id + state) { await files.answer(me, { move: m.id, state, ...(error ? { error } : {}) }); answered = m.id + state; shown = Date.now(); } };
    // First of all: also a server that can't go along must not change the old database any more.
    if (m.state === "closing") await live.hold();
    if (prepared?.move !== m.id) {
      prepared = { move: m.id, opened: null };
      try { prepared.opened = await openChoice(m.to); } catch (e) { prepared.error = why(e); }
    }
    if (!prepared.opened) return say("failed", prepared.error);
    return say(m.state === "closing" ? "held" : "ready");
  }
  /** The shop is on another database now. Until this server is too, it changes nothing. */
  async function adopt(cur: Choice) {
    await live.hold();
    const opened = prepared?.opened && prepared.move === cur.id ? prepared.opened : await openChoice(cur);
    prepared = null; answered = "";
    using = { id: cur.id, driver: cur.driver, name: cur.name, about: cur.about, since: cur.since };
    live.use(opened.store);
    console.log(`The shop is on another database now: ${cur.about}.`);
    await files.answer(me, null);
    shown = Date.now();
  }
  /** Waits until every other server has said this about the move. */
  async function others(m: Move, state: "ready" | "held", stop: AbortSignal) {
    for (const until = Date.now() + T.answerMs; ; await new Promise((ok) => setTimeout(ok, T.pollMs / 4))) {
      stop.throwIfAborted();
      await files.answer(me, null);
      const missing: string[] = [];
      for (const s of (await files.servers(me, T.goneMs)).filter((x) => x !== me)) {
        const a = await files.answerOf(s).catch(() => null);
        if (a?.move === m.id && a.state === "failed") throw new Error(`Another server of the shop can't use the new database: ${a.error}`);
        if (a?.move !== m.id || (a.state !== state && a.state !== "held")) missing.push(s);
      }
      if (!missing.length) return;
      if (Date.now() > until) throw new Error(`${missing.length === 1 ? "Another server" : `${missing.length} other servers`} of the shop didn't answer in time`);
    }
  }

  // ---------------------------------------------------------------- trying a database
  const fail = (message: string, code: string, status = 409, fields?: FieldIssue[]) => Object.assign(new AddonError(message, code, status), fields ? { fields } : {});
  /** Opens what the owner wrote, and makes sure that it does what a database has to. `values`: as they will be saved. */
  async function tryOut(t: Target): Promise<{ driver: Driver; values: Values; secrets: Record<string, string>; opened: Opened; found: Found }> {
    const driver = await drivers.get(t.driver);
    if (!driver) throw fail("There is no such database addon.", "not_found", 404);
    const c = drivers.check(driver, { ...withDefaults(driver.fields, t.values as Values), ...t.secrets });
    if (c.issues.length) throw fail("Please fix the highlighted fields.", "invalid", 400, c.issues);
    const isSecret = (k: string) => driver.fields.some((f) => f.key === k && f.type === "secret");
    const pick = (secret: boolean) => Object.fromEntries(Object.entries(c.values).filter(([k]) => isSecret(k) === secret));
    const secrets = pick(true) as Record<string, string>;
    /** A database may repeat what it was given in its messages. */
    const told = (e: unknown) => Object.values(secrets).reduce((m, s) => m.replaceAll(s, "…"), why(e)).slice(0, 500);
    let opened: Opened;
    try { opened = await drivers.open(driver, c.values, driver.files); } catch (e) { throw fail(`It can't be opened: ${told(e)}`, "cant_open", 422); }
    try {
      const s = opened.store, names = await s.collections(), st = await stateOf(s);
      // The same database can be written in many ways. So: does something saved here turn up there?
      if (names.includes("locks")) {
        const id = `probe-${randomUUID()}`;
        await live.collection("locks").insert({ id, holder: me, expiresAt: new Date().toISOString() });
        try { if (await s.collection("locks").get(id)) throw fail("This is the database the shop is using now.", "same_database"); } finally { await live.collection("locks").delete(id); }
      }
      const count = async (n: string) => (names.includes(n) ? s.collection(n).count() : 0);
      let found: Found = { kind: "empty" };
      if (st?.state === "unfinished") found = { kind: "unfinished" };
      else if (names.includes("settings") && names.includes("users") && (await count("users"))) found = { kind: "shop", name: String((await s.collection("settings").get("shop"))?.name ?? ""), products: await count("products"), orders: await count("orders"), customers: await count("customers"), ...(st?.state === "moved" ? { movedAt: st.at } : {}) };
      // Tables without anything in them are what a first start that was given up leaves.
      else { const other = []; for (const n of names) if (!n.startsWith("os_") && (await count(n))) other.push(n); if (other.length) throw fail(`There is something in it that isn't a shop: ${other.slice(0, 5).join(", ")}${other.length > 5 ? ` and ${other.length - 5} more` : ""}. Use one that is only for OpenShop.`, "other_data"); }
      try { await within(T.checkMs, "Trying it out", checkStore(s)); } catch (e) { throw fail(`It doesn't do everything OpenShop needs from a database: ${told(e)}`, "check_failed", 422); }
      return { driver, values: pick(false), secrets, opened, found };
    } catch (e) { await opened.store.close().catch(() => undefined); throw e instanceof AddonError ? e : fail(`It can't be used: ${told(e)}`, "cant_use", 422); }
  }
  async function check(t: Target): Promise<{ name: string; about: string; found: Found }> {
    const r = await tryOut(t);
    await r.opened.store.close();
    return { name: r.driver.manifest.name, about: r.opened.about, found: r.found };
  }

  // ---------------------------------------------------------------- the move
  let moving: { move: Move; stop: AbortController; done: Promise<void> } | null = null, starting = false;
  /** Only one at a time, on whichever server. A server that stopped in the middle of one gives way. */
  async function take() {
    const busy = () => fail("The shop is being moved to another database already.", "busy");
    if (moving || starting) throw busy();
    starting = true;
    try {
      if (await files.takeLock(me)) return;
      const m = await files.move();
      // Before a move is written down, the new database is tried out. That takes a while too.
      if (m && !m.endedAt ? !alive(m) : (await files.lockAgeMs()) > T.openMs + T.checkMs + 30_000) { await files.releaseLock(); if (await files.takeLock(me)) return; }
      starting = false;
    } catch (e) { starting = false; throw fail(`The server can't write to its addons folder (${files.dir}): ${why(e)}`, "not_writable", 503); }
    throw busy();
  }
  /**
   * Starts the move; it goes on in the background (see `view`). `replace`: the owner knows that the shop that is in the
   * new database will be gone. `indexes`: makes the shop's indexes.
   */
  async function start(t: Target & { replace?: boolean }, user: string, indexes: (s: DataStore) => Promise<void>): Promise<void> {
    await take();
    try {
      const { driver, values, secrets, opened, found } = await tryOut(t);
      try {
        if (found.kind === "shop" && !t.replace) throw fail("There is a shop in this database already. It would be deleted.", "has_shop");
        const at = new Date().toISOString(), sealed: Record<string, string> = {};
        for (const [k, v] of Object.entries(secrets)) sealed[k] = await vault.seal(`database.${driver.id}`, k, v);
        const to: Choice = { id: randomUUID(), driver: driver.id, name: driver.manifest.name, about: opened.about.replace(/^the new file/, "the file"), values, secrets: sealed, files: driver.files, since: at, by: user };
        const move: Move = { id: to.id, holder: me, by: user, startedAt: at, endedAt: null, state: "copying", from: { name: using.name, about: using.about }, to, progress: { pass: 1, collection: null, documents: 0, total: 0, different: null }, beat: at, error: null };
        await files.forgetDecisions();
        await files.setMove(move);
        await audit(openDb(live), user, "move-start", "database", driver.id, { about: using.about }, { about: to.about });
        const stop = new AbortController();
        moving = { move, stop, done: Promise.resolve() };
        moving.done = run(move, opened, stop, indexes).finally(() => { moving = null; });
      } catch (e) { await opened.store.close().catch(() => undefined); throw e; }
    } catch (e) { await files.releaseLock(me); throw e; }
    finally { starting = false; }
  }

  async function run(m: Move, to: Opened, stop: AbortController, indexes: (s: DataStore) => Promise<void>): Promise<void> {
    const from = live.current, p = m.progress;
    let committed = false, saving: Promise<void> = Promise.resolve();
    const save = () => (saving = saving.catch(() => undefined).then(async () => { m.beat = `${new Date().toISOString()}-${randomUUID().slice(0, 4)}`; await files.setMove(m); }));
    const beat = setInterval(() => void (async () => { if (m.state === "copying" && (await files.cancelRequested(m.id))) stop.abort(new Error("cancelled")); await save(); if (Date.now() - shown > T.presenceMs) { shown = Date.now(); await files.answer(me, null); } })().catch((e) => console.error("database: the move's progress wasn't saved", e)), Math.min(1000, T.pollMs));
    const copying = { signal: stop.signal, onProgress: (x: { collection: string; documents: number }) => { p.collection = x.collection; p.documents = x.documents; } };
    const pass = async (verify = false) => { p.pass++; p.documents = 0; return (p.different = await copyChanges(from, to.store, { ...copying, verify })); };
    try {
      await others(m, "ready", stop.signal);
      await emptyStore(to.store);
      await to.store.collection(STATE).insert({ id: "state", state: "unfinished", at: m.startedAt });
      for (const n of await from.collections()) p.total += await from.collection(n).count();
      await copyAll(from, to.store, copying);
      // These take a while with many records, and none of them can stand in the way of what is still to be copied.
      await shopIndexes(to.store);
      // Until little is left, or a pass leaves as much as the one before: that is what changes while one goes on.
      for (let before = Infinity, now = await pass(); now > T.fewChanges && now < before * 0.7 && p.pass < T.maxPasses; ) { before = now; now = await pass(); }

      m.state = "closing";
      await save();
      await live.hold();
      await others(m, "held", stop.signal);
      // Nothing changes any more: every document is compared, and what was different is read again after it was copied.
      await pass(true);
      await indexes(to.store);
      await to.store.drop(STATE);
      await save();
      stop.signal.throwIfAborted();
      if ((await files.decide(m.id, "commit")) !== "commit") throw new Error("this server didn't answer for a while, so another one gave the move up");
      committed = true;
      // From here on the shop is on the new database, and nothing may stop it.
      while (!(await files.setCurrent({ ...m.to, since: new Date().toISOString() }).then(() => true, (e) => { console.error("database: trying again to write down which database is in use:", e); return false; }))) await new Promise((ok) => setTimeout(ok, 1000));
      await from.collection(STATE).insert({ id: "state", state: "moved", at: new Date().toISOString(), to: m.to.about }).catch((e) => console.error("database: the old database wasn't marked as left", e));
      using = { id: m.to.id, driver: m.to.driver, name: m.to.name, about: m.to.about, since: new Date().toISOString() };
      live.use(to.store);
      m.state = "done";
      console.log(`The shop is on another database now: ${m.to.about}.`);
    } catch (e) {
      // After the decision nothing can fail any more.
      if (committed) throw e;
      const cancelled = stop.signal.aborted && (stop.signal.reason as Error)?.message === "cancelled";
      m.state = cancelled ? "cancelled" : "failed";
      m.error = cancelled ? null : stop.signal.aborted ? "The server was stopped." : why(e);
      if (!cancelled) console.error(`The move to ${m.to.about} failed; the shop stays where it is.`, e);
      live.release();
      await to.store.close().catch(() => undefined);
    } finally {
      await audit(openDb(live), m.by, committed ? "move" : m.state === "cancelled" ? "move-cancel" : "move-fail", "database", m.to.driver, { about: m.from.about }, { about: m.to.about, ...(m.error ? { error: m.error } : {}) }).catch((e) => console.error("database: no entry in the history", e));
      clearInterval(beat);
      m.endedAt = new Date().toISOString();
      await save().catch((e) => console.error("database: the end of the move wasn't saved", e));
      await files.releaseLock(me).catch(() => undefined);
      await files.answer(me, null).catch(() => undefined);
    }
  }
  /** Only while the shop goes on. The last part is short, and can't be stopped safely from outside. */
  async function cancel(): Promise<void> {
    const m = await files.move();
    if (!m || m.endedAt || !alive(m)) throw fail("There is no move to stop.", "no_move");
    if (m.state !== "copying") throw fail("It is in its last part, which can't be stopped any more.", "too_late");
    await files.requestCancel(m.id);
  }

  async function view(installed: string[]) {
    const m = await files.move(), d = [...drivers.included(), ...(await Promise.all(installed.map(drivers.get))).filter((x): x is Driver => !!x)];
    const cur = await files.current();
    return {
      current: { driver: using.driver, name: using.name, about: using.about, since: using.since, fromEnvironment: using.id === null },
      // Settings of the one in use, so that its form shows them; never its secrets.
      drivers: d.map((x) => ({ id: x.id, name: x.manifest.name, description: x.manifest.description ?? "", version: x.manifest.version, developer: x.manifest.developer.name, included: x.included, fields: x.fields, values: cur?.driver === x.id ? cur.values : {} })),
      move: m && { state: m.endedAt || alive(m) ? m.state : "failed", from: m.from, to: { driver: m.to.driver, name: m.to.name, about: m.to.about }, progress: m.progress, startedAt: m.startedAt, endedAt: m.endedAt, error: m.endedAt || alive(m) ? m.error : STOPPED },
      servers: (await files.servers(me, T.goneMs)).length,
    };
  }

  // ---------------------------------------------------------------- for the addons service
  /** The driver in use, or the one a move is going to: it can't be removed. */
  async function isInUse(id: string): Promise<boolean> { const m = await files.move(); return using.driver === id || (!!m && !m.endedAt && alive(m) && m.to.driver === id); }
  /** Whether a new version of the driver in use, still in another folder, opens the shop's database. */
  async function tryVersion(id: string, dir: string): Promise<void> {
    const cur = await files.current();
    if (cur?.driver !== id) return;
    const o = await drivers.openFrom(dir, await settingsOf(cur));
    try { await o.store.collection("settings").get("shop"); } finally { await o.store.close(); }
  }
  /** A new version of the driver in use was installed. It is used from the next start on. */
  async function upgraded(id: string, f: { fingerprint: string; dependencies: string | null }): Promise<void> {
    const cur = await files.current();
    if (cur?.driver === id) await files.setCurrent({ ...cur, files: f });
  }

  async function close(): Promise<void> {
    closed = true;
    clearInterval(timer);
    if (moving) { moving.stop.abort(new Error("stopped")); await moving.done; }
    await looking?.catch(() => undefined);
    await prepared?.opened?.store.close().catch(() => undefined);
    await files.leave(me).catch(() => undefined);
  }
  return { open, view, check, start, cancel, isInUse, isIncluded, tryVersion, upgraded, close, /** For tests: until the move that is going on here has ended. */ settled: async () => { await moving?.done; } };
}
export type Database = ReturnType<typeof createDatabase>;
