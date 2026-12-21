// Installing, upgrading and removing addons. One path for every way in (a zip from the backoffice, a zip through the
// API, a folder on the server): describe the package, check what it asks for, get its dependencies, put it in place,
// record it. Only the record makes an addon exist: a folder alone does nothing.
import { randomUUID } from "node:crypto";
import { cp, lstat, mkdir, mkdtemp, readdir, rename, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import semver from "semver";
import { DuplicateKeyError, type DataStore } from "@openshop/db";
import { ADDON_API_VERSION, addonViews, capabilitiesOf, checkValues, listParts, placesOf, RECORDS, withDefaults, type AddonManifest, type Field, type FieldIssue, type Risk } from "@openshop/addons";
import { audit } from "../audit.ts";
import { CONFIG } from "../config.ts";
import { readChargeOptions, rememberCosts, restingWithout } from "../costs.ts";
import type { ThemeSource } from "../site/addons.ts";
import { slotKey } from "../site/addons.ts";
import { cleanLook, forgetSettings, getSettings } from "../settings.ts";
import { shopIndexes } from "../database/indexes.ts";
import type { Db } from "../types.ts";
import { auditDependencies, installDependencies, planDependencies, type DependencyPlan } from "./dependencies.ts";
import { createDeliveries } from "./deliveries.ts";
import { contentsOf, dependencyContents, pruneStore, readManifest, readSettings, shareFiles, unpackZip } from "./files.ts";
import { createAddonLog } from "./log.ts";
import { AddonFailure, type ShopVisitor } from "./process.ts";
import { createRuntime, saysOf } from "./runtime.ts";
import { createVault } from "./secrets.ts";
import { createShopAccess } from "./shop.ts";
import { createStorage } from "./storage.ts";
import { AddonError, type AcceptedRisk, type Addon, type AddonConfig, type AddonSource, type AddonState, type Review } from "./types.ts";

const LOCK = "addons";
const STAGING = ".staging";
const FOLDER = /^[a-z0-9]+\.[a-z0-9]+$/;
const exists = async (p: string) => !!(await lstat(p).catch(() => null));

/** What the addons have to know about the shop's database (see database/database.ts). */
export interface DatabaseInUse { isInUse(id: string): Promise<boolean>; isIncluded(id: string): boolean; tryVersion(id: string, dir: string): Promise<void>; upgraded(id: string, files: { fingerprint: string; dependencies: string | null }): Promise<void> }

/**
 * `onChange`: an addon was installed, turned on or off, changed or removed. `prepareTheme`: compiles the shop's pages with
 * a theme without using them, and throws when they can't be.
 */
export function createAddons(db: Db, cfg: AddonConfig, onChange: () => Promise<void> = async () => undefined, prepareTheme: (theme: ThemeSource | null) => Promise<unknown> = async () => undefined, database: DatabaseInUse | null = null) {
  const folderOf = (id: string) => join(cfg.dir, id);
  const vault = createVault(cfg.secrets), storage = createStorage(db), log = createAddonLog(db);
  const runtime = createRuntime({ db, cfg, storage, vault, log, shop: createShopAccess(db), checkoutChanged: async (id) => { await db.addons.updateWhere(id, {}, { inc: { checkoutVersion: 1 } }); await askOptions(id); await rememberCosts(db); } });
  // Someone else changing addons right now isn't a problem here: it is looked at again in a few seconds.
  const deliveries = createDeliveries(db, runtime, log, (id) => locked(() => activate(id)).catch((e) => { if (!(e instanceof AddonError)) throw e; }));
  const { statusOf } = runtime;

  // ---------------------------------------------------------------- one change at a time, on every server process
  async function locked<T>(fn: (work: string) => Promise<T>): Promise<T> {
    const holder = randomUUID(), now = Date.now(), expiresAt = new Date(now + CONFIG.addons.lockTtlMs).toISOString();
    let mine = false;
    try { await db.locks.insert({ id: LOCK, holder, expiresAt }); mine = true; } catch (e) { if (!(e instanceof DuplicateKeyError)) throw e; }
    if (!mine) {
      const cur = await db.locks.get(LOCK);
      mine = !!cur && Date.parse(cur.expiresAt) <= now && !!(await db.locks.updateWhere(LOCK, { holder: cur.holder, expiresAt: cur.expiresAt }, { set: { holder, expiresAt } }));
    }
    if (!mine) throw new AddonError("Another addon is being installed or removed right now. Try again in a moment.", "busy", 409);
    const work = join(cfg.dir, STAGING, holder);
    try {
      // Anything left here is from a change that was interrupted: nobody else can be using it while we hold the lock.
      await rm(join(cfg.dir, STAGING), { recursive: true, force: true });
      await mkdir(work, { recursive: true });
      const done = await fn(work);
      await onChange().catch((e) => console.error("addons: the change wasn't passed on", e));
      return done;
    } catch (e) {
      if (["EACCES", "EROFS", "ENOSPC"].includes((e as NodeJS.ErrnoException).code ?? "")) throw new AddonError(`The server can't write to its addons folder (${cfg.dir}): ${(e as Error).message}`, "not_writable", 503);
      throw e;
    } finally {
      await rm(join(cfg.dir, STAGING), { recursive: true, force: true }).catch((e) => console.error("addons: could not clean up", e));
      await db.locks.updateWhere(LOCK, { holder }, { set: { expiresAt: new Date(0).toISOString() } });
    }
  }

  // ---------------------------------------------------------------- what is installed
  async function folderDir(folder: string): Promise<string> {
    const dir = folderOf(folder);
    const s = FOLDER.test(folder) ? await (cfg.developerMode ? stat(dir) : lstat(dir)).catch(() => null) : null;
    if (!s?.isDirectory()) throw new AddonError(`There is no folder "${folder}" in the server's addons folder.`, "no_folder", 404);
    return dir;
  }

  /** Folders someone put on the server that aren't registered. They do nothing until they are. */
  async function unregistered(known: Set<string>) {
    const out: { folder: string; name: string | null; version: string | null; problem: string | null }[] = [];
    for (const folder of (await readdir(cfg.dir).catch(() => [] as string[])).sort()) {
      if (folder.startsWith(".") || known.has(folder) || !(await stat(folderOf(folder)).catch(() => null))?.isDirectory()) continue;
      try { const m = await readManifest(await folderDir(folder)); checkFolderName(folder, m.id); out.push({ folder, name: m.name, version: m.version, problem: null }); }
      catch (e) { if (!(e instanceof AddonError)) throw e; out.push({ folder, name: null, version: null, problem: FOLDER.test(folder) ? [e.message, ...e.issues.slice(0, 3).map((i) => `${i.path}: ${i.message}`)].join(" ") : "An addon's folder is named after its id, for example acme.parcel." }); }
    }
    return out;
  }
  const checkFolderName = (folder: string, id: string) => { if (folder !== id) throw new AddonError(`The folder must have the addon's id as its name: ${id}`, "folder_name"); };

  async function view(a: Addon) {
    const { settings, pausedUntil: _p, active: _a, setUp: _s, ...rest } = a;
    const isDatabase = a.manifest.type === "database", status = await statusOf(a);
    if (isDatabase && status.status === "installed" && (await database?.isInUse(a.id))) status.status = "on";
    return { ...rest, enabled: !!a.enabled, ...status, capabilities: capabilitiesOf(a.manifest), hasSettings: !isDatabase && !!(settings?.length ?? a.manifest.settings), failedEvents: a.manifest.events?.length ? await db.addonDeliveries.count({ addonId: a.id, state: "failed" }) : 0 };
  }
  async function list() {
    const items = await db.addons.find({}, { sort: { id: 1 } }), ids = new Set(items.map((a) => a.id));
    // Data of addons that aren't installed (any more).
    const kept = (await db.addonState.find({}, { sort: { id: 1 } })).filter((s) => !ids.has(s.id)).map((s) => ({ id: s.id, name: s.name, version: s.removed?.version ?? null, removedAt: s.removed?.at ?? null }));
    return { items: await Promise.all(items.map(view)), folders: await unregistered(ids), kept };
  }
  async function get(id: string) {
    const a = await db.addons.get(id);
    // Offers on what only this addon adds: they would rest without it.
    return a && { ...(await view(a)), storage: await storage.summary(a.manifest), places: placesOf(a.manifest), offers: await restingWithout(db, id) };
  }
  const need = async (id: string) => { const a = await db.addons.get(id); if (!a) throw new AddonError("This addon isn't installed.", "not_found", 404); return a; };
  const says = (a: Pick<Addon, "manifest">, e: unknown) => saysOf(a.manifest.name, e);

  // ---------------------------------------------------------------- on and off
  async function activate(id: string): Promise<string | null> { const notice = await turnOn(id); await askOptions(id); return notice; }
  /** What its charges can be depends on its settings, so it is asked whenever it starts or they change. */
  async function askOptions(id: string): Promise<void> {
    const a = await db.addons.get(id);
    if (!a?.active || !a.manifest.checkout?.charges?.length || (await statusOf(a)).status !== "on") return;
    try { const raw = await runtime.callChargeOptions(a); await db.addons.updateWhere(id, {}, { set: { chargeOptions: raw === null ? {} : readChargeOptions(a.manifest, raw) } }); }
    catch (e) { await log.write(id, "error", `It couldn't say what its charges can be: ${(e as Error).message}`); }
  }
  /** Runs onEnable once an addon can really start: it is turned on, its settings are complete, its files are right. */
  async function turnOn(id: string): Promise<string | null> {
    const a = await db.addons.get(id);
    if (!a || a.active || a.manifest.type !== "extension" || (await statusOf(a)).status !== "on") { deliveries.wake(); return null; }
    try {
      await runtime.callHook(a, "onEnable", {});
      await db.addons.updateWhere(id, {}, { set: { active: true } });
      deliveries.wake();
      return null;
    } catch (e) {
      await db.addons.updateWhere(id, {}, { set: { enabled: false } });
      await log.write(id, "error", `Couldn't be turned on: ${(e as Error).message}`);
      await runtime.stop(id);
      return `It stays off. ${says(a, e)}`;
    }
  }
  /** Addons installed before OpenShop could run them haven't been set up yet. */
  async function ensureSetUp(a: Addon): Promise<void> {
    if (a.setUp || a.manifest.type !== "extension" || (await runtime.filesOf(a)).status !== "ok") return;
    const settings = await readSettings(folderOf(a.id), a.manifest);
    await setUp(folderOf(a.id), a.manifest, settings, a);
    await db.addons.updateWhere(a.id, {}, { set: { settings, setUp: a.manifest.version } });
  }
  // ---------------------------------------------------------------- themes
  /** Whether the shop's pages can be made with a theme: found out before anything changes. */
  async function tryTheme(theme: ThemeSource | null): Promise<void> {
    try { await prepareTheme(theme); }
    catch (e) { throw new AddonError(`${theme ? `The shop's pages can't be made with ${theme.manifest.name}` : "The shop's pages can't be made"}. Nothing was changed.`, "theme_failed", 422, [{ path: theme?.manifest.name ?? "OpenShop", message: (e as Error).message }]); }
  }
  /**
   * Uses a theme, or none (null). One is in use at a time. `look`: also its colours and font. What was there before is
   * remembered, also for `back`.
   */
  async function useTheme(id: string | null, user: string, opts: { look?: boolean; back?: boolean } = {}) {
    return locked(async () => {
      const settings = await getSettings(db), before = settings.themeBefore ?? null, current = (await db.addons.find({ enabled: true })).find((a) => a.manifest.type === "theme") ?? null;
      if (opts.back) { if (!before) throw new AddonError("There is nothing to go back to.", "nothing_before", 409); id = before.id; }
      const next = id === null ? null : await need(id);
      if (next && next.manifest.type !== "theme") throw new AddonError(`${next.manifest.name} isn't a theme.`, "not_a_theme", 409);
      if (next && (await runtime.filesOf(next)).status !== "ok") throw new AddonError(`${next.manifest.name} can't be used: its files were changed or are gone. Install it again.`, "files_changed", 409);
      await tryTheme(next && { id: next.id, manifest: next.manifest, dir: folderOf(next.id) });
      const look = opts.back ? before!.look : opts.look && next?.manifest.theme?.look ? cleanLook({ ...settings.theme, ...next.manifest.theme.look }) : settings.theme;
      for (const a of [current, next]) if (a && !!a.enabled !== (a.id === id)) await db.addons.updateWhere(a.id, {}, { set: { enabled: a.id === id } });
      await db.settings.update("shop", { theme: look, themeBefore: { id: current?.id ?? null, look: settings.theme, at: new Date().toISOString() } });
      forgetSettings(db);
      await audit(db, user, "theme", "settings", "shop", { theme: current?.id ?? null, look: settings.theme }, { theme: id, look });
    });
  }
  /** Turns places where something of an addon appears by itself, in the shop and in the backoffice, on and off. */
  async function setSlots(id: string, off: string[], user: string) {
    return locked(async () => {
      const a = await need(id), known = [...(a.manifest.storefront?.slots ?? []).map(slotKey), ...placesOf(a.manifest).map((p) => p.key)], slotsOff = known.filter((k) => off.includes(k));
      await db.addons.updateWhere(id, {}, { set: { slotsOff } });
      await audit(db, user, "update", "addon", id, { slotsOff: a.slotsOff ?? [] }, { slotsOff });
      return (await get(id))!;
    });
  }

  /** Databases aren't turned on and off: the shop moves from one to another. */
  const notDatabase = (a: Addon) => { if (a.manifest.type === "database") throw new AddonError(`${a.manifest.name} is a database. Choose which one the shop uses on the Database screen.`, "is_database", 409); return a; };
  async function enable(id: string, user: string) {
    if (notDatabase(await need(id)).manifest.type === "theme") { await useTheme(id, user); return { addon: (await get(id))!, notice: null }; }
    return locked(async () => {
      const a = await need(id);
      await ensureSetUp(a);
      await db.addons.updateWhere(id, {}, { set: { enabled: true, halted: null } });
      if (!a.enabled) await audit(db, user, "enable", "addon", id, { enabled: !!a.enabled }, { enabled: true });
      const notice = await activate(id);
      return { addon: (await get(id))!, notice };
    });
  }
  async function disable(id: string, user: string) {
    const theme = notDatabase(await need(id));
    if (theme.manifest.type === "theme") { if (theme.enabled) await useTheme(null, user); return { addon: (await get(id))!, notice: null }; }
    return locked(async () => {
      const a = await need(id);
      await db.addons.updateWhere(id, {}, { set: { enabled: false, active: false, halted: null } });
      if (a.enabled) await audit(db, user, "disable", "addon", id, { enabled: true }, { enabled: false });
      let notice: string | null = null;
      if (a.active && (await runtime.filesOf(a)).status === "ok") try { await runtime.callHook(a, "onDisable", {}, { timeoutMs: CONFIG.addons.runtime.configureMs }); } catch (e) { notice = `It is off now. ${says(a, e)}`; await log.write(id, "error", `onDisable failed: ${(e as Error).message}`); }
      await runtime.stop(id);
      return { addon: (await get(id))!, notice };
    });
  }

  // ---------------------------------------------------------------- its pages in the backoffice
  /** Addons that are on and have something for the backoffice, and whether the owner left a place of theirs on. */
  async function inBackoffice(): Promise<{ addon: Addon; shown: (key: string) => boolean }[]> {
    const out = [];
    for (const a of await db.addons.find({ enabled: true }, { sort: { id: 1 } })) if (a.manifest.backoffice && (await statusOf(a)).status === "on") out.push({ addon: a, shown: (key: string) => !a.slotsOff?.includes(key) });
    return out;
  }
  /** Every page of the addons that are on. Who may open which is up to the caller. */
  const views = async () => (await inBackoffice()).flatMap(({ addon, shown }) => addonViews(addon.manifest).filter((v) => v.kind === "screen" || shown(`${v.kind}/${v.id}`)).map((v) => ({ ...v, addon })));
  /** What they add to the lists, the same way. */
  async function inLists() {
    const on = await inBackoffice();
    return {
      buttons: on.flatMap(({ addon, shown }) => (addon.manifest.backoffice!.buttons ?? []).filter((b) => shown(`button/${b.id}`)).map((b) => ({ ...b, addon }))),
      lists: on.flatMap(({ addon, shown }) => RECORDS.flatMap((r) => {
        const p = listParts(addon.manifest, r), columns = p.columns.filter((f) => shown(`column/${r}/${f.key}`)), filters = p.filters.filter((f) => shown(`filter/${r}/${f.key}`));
        return columns.length || filters.length ? [{ addon, on: r, columns, filters }] : [];
      })),
    };
  }
  /** Someone pressed one of its buttons for these records. What the addon says about it is for them. */
  async function press(id: string, button: string, ids: string[], who: { name: string; owner: boolean }): Promise<string | null> {
    const b = (await inLists()).buttons.find((x) => x.addon.id === id && x.id === button);
    if (!b) throw new AddonError("This button isn't available: the addon is off or has been removed.", "not_found", 404);
    if (!b.action) return null;
    const value = await run(b.addon, b.action, { ids }, { ...who, view: button, record: null });
    return typeof value === "string" && value.trim() ? value.trim().slice(0, 300) : null;
  }
  async function action(id: string, view: string, name: string, input: unknown, who: { name: string; owner: boolean; record: { type: string; id: string } | null }) {
    const v = (await views()).find((x) => x.addon.id === id && x.id === view);
    if (!v) throw new AddonError("This page isn't available: the addon is off or has been removed.", "not_found", 404);
    if (!v.actions?.includes(name)) throw new AddonError(`The manifest doesn't let the page "${view}" call "${name}" (actions).`, "forbidden", 403);
    return run(v.addon, name, input, { ...who, view });
  }
  async function run(a: Addon, name: string, input: unknown, who: { name: string; owner: boolean; view: string; record: { type: string; id: string } | null }): Promise<unknown> {
    try {
      const value = await runtime.callAction(a, name, input, who);
      if (JSON.stringify(value ?? null).length > CONFIG.addons.runtime.maxAnswerBytes) throw new Error("the answer is too big");
      return value ?? null;
    } catch (e) {
      // An expected "no" (the carrier refuses) and a mistake look the same here: both are told, and both are in the log.
      await log.write(a.id, "warn", `${name} (${who.view}) failed: ${(e as Error).message}`);
      throw new AddonError((e as Error).message.slice(0, 1000), "addon_failed", 422);
    }
  }

  /** What one of its blocks in the shop asks for, on behalf of a visitor. */
  async function shopAction(id: string, name: string, input: unknown, visitor: Omit<ShopVisitor, "customer"> & { customer: ShopVisitor["customer"] }): Promise<unknown> {
    const a = await db.addons.get(id);
    if (!a?.enabled || !a.active || !a.manifest.storefront?.actions?.includes(name) || (await statusOf(a)).status !== "on") throw new AddonError("This isn't available right now.", "not_found", 404);
    const sees = a.manifest.capabilities?.data?.includes("customers.read");
    try {
      const value = await runtime.callShopAction(a, name, input, { ...visitor, customer: sees ? visitor.customer : null });
      if (JSON.stringify(value ?? null).length > CONFIG.addons.runtime.maxShopAnswerBytes) throw new Error("the answer is too big");
      return value ?? null;
    } catch (e) {
      await log.write(id, "warn", `${name} (from the shop) failed: ${(e as Error).message}`);
      // Only what the addon says itself is for visitors.
      throw new AddonError(e instanceof AddonFailure && e.kind === "threw" ? e.message.slice(0, 300) : "This isn't available right now.", "addon_failed", 422);
    }
  }

  // ---------------------------------------------------------------- the checkout
  /** Addons that take part in the checkout. `ready`: it can be asked right now. One that was never set up doesn't count yet. */
  async function inCheckout(): Promise<{ addon: Addon; ready: boolean }[]> {
    const all = (await db.addons.find({ enabled: true }, { sort: { installedAt: 1 } })).filter((a) => a.active && a.manifest.checkout);
    return Promise.all(all.map(async (addon) => ({ addon, ready: (!addon.pausedUntil || Date.parse(addon.pausedUntil) < Date.now()) && (await statusOf(addon)).status === "on" })));
  }

  // ---------------------------------------------------------------- settings
  const emptyState = (a: Pick<Addon, "id" | "manifest">): AddonState => ({ id: a.id, name: a.manifest.name, values: {}, secrets: {}, storage: null, removed: null, version: 0, updatedAt: new Date().toISOString() });
  async function settingsView(id: string) {
    const a = notDatabase(await need(id));
    const fields = a.settings ?? (await readSettings(folderOf(id), a.manifest)), state = (await db.addonState.get(id)) ?? emptyState(a);
    const usable = await runtime.usableSecrets(id, state);
    return {
      id, name: a.manifest.name, fields, values: withDefaults(fields, state.values), version: state.version,
      // Never the secrets themselves: only whether there is one, and whether this server can open it.
      secrets: Object.fromEntries(fields.filter((f) => f.type === "secret").map((f) => [f.key, { set: f.key in state.secrets, usable: usable.has(f.key), at: state.secrets[f.key]?.at ?? null }])),
    };
  }
  /**
   * `secrets`: only the ones to change (null removes one). The addon checks the new settings before they are saved
   * (onConfigure) unless `skipCheck`: its service may be down just when the owner needs to change something.
   */
  async function saveSettings(id: string, body: { values: unknown; secrets?: Record<string, string | null>; version: number; skipCheck?: boolean }, user: string) {
    return locked(async () => {
      const a = notDatabase(await need(id));
      await ensureSetUp(a);
      const fields: Field[] = (await need(id)).settings ?? [], state = (await db.addonState.get(id)) ?? emptyState(a);
      if (body.version !== state.version) throw new AddonError("The settings were changed by someone else. Reload and try again.", "version_conflict", 409);
      const secretFields = fields.filter((f) => f.type === "secret"), issues: FieldIssue[] = [];
      const r = checkValues(fields.filter((f) => f.type !== "secret"), body.values);
      issues.push(...r.issues);
      const given = checkValues(secretFields, Object.fromEntries(Object.entries(body.secrets ?? {}).map(([k, v]) => [k, v ?? ""])), { partial: true });
      issues.push(...given.issues);
      const changed: Record<string, string | null> = Object.fromEntries(Object.keys(body.secrets ?? {}).filter((k) => secretFields.some((f) => f.key === k)).map((k) => [k, (given.values[k] as string | undefined) ?? null]));
      const usable = await runtime.usableSecrets(id, state);
      for (const f of secretFields) if (f.required && (f.key in changed ? changed[f.key] === null : !usable.has(f.key)) && !issues.some((i) => i.field === f.key)) issues.push({ field: f.key, message: f.key in state.secrets && !usable.has(f.key) && !(f.key in changed) ? "can't be opened on this server. Please type it again" : "is required" });
      if (issues.length) { const e = new AddonError("Please fix the highlighted fields.", "invalid", 400); e.fields = issues; throw e; }
      const cur = await need(id);
      if (!body.skipCheck && cur.manifest.type === "extension" && (await runtime.filesOf(cur)).status === "ok") {
        try { await runtime.callHook(cur, "onConfigure", { settings: withDefaults(fields, r.values), changedSecrets: Object.keys(changed) }, { timeoutMs: CONFIG.addons.runtime.configureMs, candidate: { values: r.values, secrets: changed } }); }
        catch (e) { throw new AddonError(says(cur, e), "refused_by_addon", 422); }
      }
      const at = new Date().toISOString(), secrets = { ...state.secrets };
      for (const [k, v] of Object.entries(changed)) if (v === null) delete secrets[k]; else secrets[k] = { sealed: await vault.seal(id, k, v), at };
      const set = { values: r.values, secrets, updatedAt: at };
      if (state.version === 0 && !(await db.addonState.get(id))) await db.addonState.insert({ ...state, ...set, version: 1 });
      else if (!(await db.addonState.updateWhere(id, { version: state.version }, { set, inc: { version: 1 } }))) throw new AddonError("The settings were changed by someone else. Reload and try again.", "version_conflict", 409);
      await audit(db, user, "settings", "addon", id, { values: state.values }, { values: r.values, ...(Object.keys(changed).length ? { secretsChanged: Object.keys(changed) } : {}) });
      const notice = await activate(id);
      return { settings: await settingsView(id), addon: (await get(id))!, notice };
    });
  }

  // ---------------------------------------------------------------- review
  /** What installing the package in `dir` would mean. `work` is an empty folder to use. */
  async function describe(dir: string, source: AddonSource, work: string): Promise<{ review: Review; plan: DependencyPlan | null; needed: Risk[]; current: Addon | null }> {
    const manifest = await readManifest(dir);
    await readSettings(dir, manifest);
    if ("folder" in source) checkFolderName(source.folder, manifest.id);
    if (database?.isIncluded(manifest.id)) throw new AddonError(`${manifest.name} comes with OpenShop.`, "included", 409);
    const current = await db.addons.get(manifest.id);
    if ("zip" in source && current?.source !== "zip" && (await exists(folderOf(manifest.id)))) {
      throw new AddonError(current ? `${manifest.name} was registered from a folder on the server. Change the files there and register it again, or remove it first.`
        : `The server's addons folder already has a folder called ${manifest.id}. Register that folder, or ask whoever runs the server to remove it.`, "folder_exists", 409);
    }
    const contents = await contentsOf(dir, cfg.developerMode);
    const plan = await planDependencies(dir, cfg.npm);
    const found = plan ? await auditDependencies(plan, cfg.npm, join(work, "audit")) : { risk: null, note: null };

    const order = current ? semver.compare(manifest.version, current.manifest.version) : 0;
    const same = !!current && current.fingerprint === contents.fingerprint && (await runtime.filesOf(current)).status === "ok" && !!(current.setUp || manifest.type !== "extension");
    const action = !current ? "install" : same ? "unchanged" : order > 0 ? "upgrade" : order < 0 ? "downgrade" : "replace";
    const capabilities = capabilitiesOf(manifest);
    const needed: Risk[] = capabilities.filter((c): c is typeof c & Risk => c.risk !== null).map(({ id, label, risk }) => ({ id, label, risk }));
    if (found.risk) needed.push(found.risk);
    if (action === "downgrade") needed.push({ id: `downgrade:${current!.manifest.version}-${manifest.version}`, label: `Go back from version ${current!.manifest.version} to ${manifest.version}`, risk: "The older version may not understand what the newer one saved." });
    const accepted = new Set(current?.acceptedRisks.map((r) => r.id));
    const had = new Set(current ? capabilitiesOf(current.manifest).map((c) => c.id) : capabilities.map((c) => c.id));
    return {
      plan, needed, current,
      review: {
        manifest, fingerprint: contents.fingerprint, files: contents.files, bytes: contents.bytes, action, installedVersion: current?.manifest.version ?? null,
        capabilities: capabilities.map((c) => ({ ...c, isNew: !had.has(c.id) })), risks: needed.filter((r) => !accepted.has(r.id)),
        dependencies: plan?.packages ?? [], notes: found.note ? [found.note] : [],
      },
    };
  }

  /** Looks at a package without installing or changing anything. */
  async function review(source: AddonSource): Promise<Review> {
    const work = await mkdtemp(join(tmpdir(), "openshop-addon-"));
    try {
      let dir = join(work, "package");
      if ("zip" in source) { await mkdir(dir); await unpackZip(source.zip, dir); } else dir = await folderDir(source.folder);
      return (await describe(dir, source, work)).review;
    } finally { await rm(work, { recursive: true, force: true }); }
  }

  // ---------------------------------------------------------------- set up
  /**
   * Makes the tables the manifest declares and runs onInstall or onUpgrade, from the package's folder. If anything
   * fails, nothing of a first installation stays, and an installed version goes on as before. (What onUpgrade had
   * already changed in the addon's own data stays: hooks have to be safe to repeat.)
   */
  async function setUp(dir: string, m: AddonManifest, settings: Field[], current: Addon | null): Promise<void> {
    const state = await db.addonState.get(m.id);
    // Data kept from an earlier installation counts as that version's.
    const from = current ? current.setUp ?? null : state?.removed?.version ?? null, first = !from && !state;
    const upgrade = !!from && from !== m.version, install = !current?.setUp;
    const merged = storage.merge(state?.storage ?? undefined, m.storage) ?? null;
    // Written first: if the server stops now, what exists so far can still be found and erased.
    if (!state) await db.addonState.insert({ ...emptyState({ id: m.id, manifest: m }), storage: merged, removed: current ? null : { at: new Date().toISOString(), version: m.version }, version: 1 });
    else await db.addonState.update(m.id, { name: m.name, storage: merged });
    const prepare = async (x: AddonManifest) => {
      try { await storage.prepare(x); }
      catch (e) { if (e instanceof DuplicateKeyError) throw new AddonError("The addon's data breaks one of its own rules: several documents share a value that must be unique. Nothing was installed.", "addon_failed", 422); throw e; }
    };
    try {
      // Before an upgrade the data may not fit the new rules yet: onUpgrade gets to fix that first.
      if (!upgrade) await prepare(m);
      await runtime.tryOut(dir, m, settings, [...(upgrade ? [{ hook: "onUpgrade", input: { from } }] : []), ...(install ? [{ hook: "onInstall", input: { keptData: !!from } }] : [])]);
      if (upgrade) await prepare(m);
    } catch (e) {
      if (first) { await storage.erase({ id: m.id, storage: merged ?? undefined }); await db.addonState.delete(m.id); await db.addonLog.deleteWhere({ addonId: m.id }); }
      else if (current) await storage.prepare(current.manifest).catch((x) => console.error("addons: indexes not restored", x));
      throw e;
    }
  }

  // ---------------------------------------------------------------- install, upgrade, register
  /**
   * `accept`: ids of the risks the owner accepts. `fingerprint` (from a review): refuse if the package is no longer
   * the one that was reviewed.
   */
  async function install(source: AddonSource, opts: { accept?: string[]; fingerprint?: string; user: string }) {
    return locked(async (work) => {
      let dir = join(work, "package");
      if ("zip" in source) { await mkdir(dir); await unpackZip(source.zip, dir); } else dir = await folderDir(source.folder);
      const { review: r, plan, needed, current } = await describe(dir, source, work);
      if (opts.fingerprint !== undefined && opts.fingerprint !== r.fingerprint) throw new AddonError("The addon's files have changed since you reviewed them. Please review them again.", "package_changed", 409);
      const missing = r.risks.filter((x) => !opts.accept?.includes(x.id));
      if (missing.length) {
        const e = new AddonError("This addon asks for things that could do harm. Accept each of them to install it.", "risks_not_accepted", 409);
        e.risks = missing;
        throw e;
      }

      const id = r.manifest.id, target = folderOf(id), modules = join(dir, "node_modules");
      // In developer mode a folder's own node_modules stay: they also hold the developer's tools.
      if (!("folder" in source && cfg.developerMode && (await exists(modules)))) {
        if (!plan && !current?.dependenciesFingerprint && (await exists(modules))) throw new AddonError("The folder has node_modules but no dependencies in package.json. Remove node_modules.", "bad_dependencies");
        let fresh: string | null = null;
        if (plan) {
          const deps = join(work, "dependencies");
          await installDependencies(plan, cfg.npm, deps);
          if (await exists(join(deps, "node_modules"))) { fresh = join(deps, "node_modules"); await shareFiles(cfg.dir, fresh); }
        }
        if (await exists(modules)) await move(modules, join(work, "old_modules"));
        if (fresh) await move(fresh, modules);
      }
      const dependenciesFingerprint = await dependencyContents(dir), settings = await readSettings(dir, r.manifest);
      // A theme that is in use: visitors would notice a mistake, so it is looked for first.
      if (r.manifest.type === "theme" && current?.enabled) await tryTheme({ id, manifest: r.manifest, dir });
      // The shop's own data: looked at with the new version before anything changes.
      const databaseInUse = r.manifest.type === "database" && !!(await database?.isInUse(id));
      if (databaseInUse) try { await database!.tryVersion(id, dir); } catch (e) { throw new AddonError(`The shop's database can't be opened with this version: ${(e as Error).message}. Nothing was changed.`, "database_failed", 422); }
      if (r.manifest.type === "extension") {
        if (current) {
          // Neither the old code nor waiting events may touch the data while it is being upgraded.
          await db.addons.updateWhere(id, {}, { set: { pausedUntil: new Date(Date.now() + CONFIG.addons.lockTtlMs).toISOString() } });
          await runtime.stop(id);
        }
        try { await setUp(dir, r.manifest, settings, current); }
        catch (e) { if (current) { await db.addons.updateWhere(id, {}, { set: { pausedUntil: null } }); deliveries.wake(); } throw e; }
      }

      // Put in place, then record. If the server stops in between, the files don't match the record: the addon shows as
      // changed and doesn't run, or (a first install) it is a folder that does nothing.
      const old = join(work, "old");
      const swap = "zip" in source;
      if (swap) { if (await exists(target)) await rename(target, old); await rename(dir, target); }
      const at = new Date().toISOString();
      const before = new Map(current?.acceptedRisks.map((x) => [x.id, x]));
      const acceptedRisks: AcceptedRisk[] = needed.map((x) => before.get(x.id) ?? { ...x, version: r.manifest.version, at, by: opts.user });
      const set = {
        manifest: r.manifest, fingerprint: r.fingerprint, dependenciesFingerprint, files: r.files, bytes: r.bytes, dependencies: r.dependencies, acceptedRisks,
        // Files someone edited on the server are theirs from now on, so OpenShop won't delete them.
        source: swap || (current?.source === "zip" && current.fingerprint === r.fingerprint) ? "zip" as const : "folder" as const, updatedAt: at, updatedBy: opts.user,
        settings, setUp: r.manifest.type === "extension" ? r.manifest.version : null, enabled: current?.enabled ?? r.manifest.type === "extension", active: current?.active ?? false, halted: null, pausedUntil: null,
      };
      try {
        if (!current) await db.addons.insert({ id, ...set, installedAt: at, installedBy: opts.user, version: 1 });
        else if (!(await db.addons.updateWhere(id, { version: current.version }, { set, inc: { version: 1 } }))) throw new AddonError("The addon changed at the same time. Please try again.", "conflict", 409);
      } catch (e) {
        if (swap) { await rename(target, join(work, "failed")); if (await exists(old)) await rename(old, target); }
        if (current) await db.addons.updateWhere(id, {}, { set: { pausedUntil: null } });
        throw e;
      }
      if (r.manifest.type === "extension") await db.addonState.update(id, { removed: null });
      if (databaseInUse) await database!.upgraded(id, { fingerprint: r.fingerprint, dependencies: dependenciesFingerprint });
      const brief = (v: string, f: string) => ({ version: v, fingerprint: f });
      await audit(db, opts.user, r.action === "unchanged" ? "replace" : r.action, "addon", id, current ? brief(current.manifest.version, current.fingerprint) : undefined,
        { ...brief(r.manifest.version, r.fingerprint), source: set.source, capabilities: r.capabilities.map((c) => c.id), acceptedRisks: r.risks.map((x) => x.id), dependencies: r.dependencies.length });
      await rm(old, { recursive: true, force: true });
      await rm(join(work, "old_modules"), { recursive: true, force: true });
      await pruneStore(cfg.dir);
      await log.write(id, "info", `${r.manifest.name} ${r.manifest.version} was ${current ? r.action === "upgrade" ? `upgraded from ${current.manifest.version}` : r.action === "downgrade" ? `installed over ${current.manifest.version}` : "installed again" : "installed"}.`);
      const notice = databaseInUse ? "The shop's database uses this version from the next start of OpenShop on." : await activate(id);
      return { addon: (await get(id))!, created: !current, notice };
    });
  }

  // ---------------------------------------------------------------- remove
  /**
   * Works even when the addon's files are gone or its code fails. Files OpenShop didn't write are left where they are.
   * Its data stays unless `eraseData`; secrets are always deleted.
   */
  async function uninstall(id: string, opts: { eraseData: boolean; user: string }): Promise<{ notice: string | null }> {
    return locked(async (work) => {
      const a = await need(id);
      if (await database?.isInUse(id)) throw new AddonError(`${a.manifest.name} is the shop's database. Move the shop to another one first.`, "in_use", 409);
      let notice: string | null = null;
      if (a.setUp && !a.halted && (await runtime.filesOf(a)).status === "ok") {
        // The addon can say goodbye to its service (unregister a webhook, for example), but it can't keep itself installed.
        try { await runtime.callHook(a, "onUninstall", { eraseData: opts.eraseData }, { timeoutMs: CONFIG.addons.runtime.configureMs }); } catch (e) { notice = `It was removed, but couldn't finish its own clean-up. ${says(a, e)}`; }
      }
      await runtime.stop(id);
      // The record goes first: whatever happens next, the addon no longer exists.
      await db.addons.delete(id);
      await audit(db, opts.user, "uninstall", "addon", id, { version: a.manifest.version, fingerprint: a.fingerprint, source: a.source }, { dataErased: opts.eraseData, ...(notice ? { notice } : {}) });
      await db.addonDeliveries.deleteWhere({ addonId: id });
      await db.addonLog.deleteWhere({ addonId: id });
      if (a.source === "zip" && (await exists(folderOf(id)))) {
        await rename(folderOf(id), join(work, "removed"));
        await rm(join(work, "removed"), { recursive: true, force: true });
        await pruneStore(cfg.dir);
      }
      const state = await db.addonState.get(id);
      if (state) {
        if (opts.eraseData || (!state.storage && !Object.keys(state.values).length)) await eraseState(state);
        else await db.addonState.update(id, { secrets: {}, removed: { at: new Date().toISOString(), version: a.setUp ?? a.manifest.version } });
      }
      return { notice };
    });
  }
  async function eraseState(s: AddonState) { await storage.erase({ id: s.id, storage: s.storage ?? undefined }); await db.addonState.delete(s.id); }
  /** Erases what an addon that was removed earlier left behind. */
  async function eraseKept(id: string, user: string): Promise<void> {
    return locked(async () => {
      const s = await db.addonState.get(id);
      if (!s) throw new AddonError("There is no data of this addon.", "not_found", 404);
      if (await db.addons.get(id)) throw new AddonError("This addon is installed. Remove it first.", "installed", 409);
      await eraseState(s);
      await audit(db, user, "erase-data", "addon", id, { name: s.name, version: s.removed?.version ?? null }, undefined);
    });
  }

  /** Makes the indexes of the shop and of every addon whose data is there, in a database it was copied to. */
  async function indexes(store: DataStore) {
    const s = createStorage({ store } as Db), states = await db.addonState.find({}), on = new Map((await db.addons.find({})).map((a) => [a.id, a.manifest]));
    await shopIndexes(store);
    // Of an addon that isn't installed, all it ever declared; of the others, what the installed version does.
    for (const st of states) await s.prepare(on.get(st.id) ?? { id: st.id, storage: st.storage ?? undefined });
  }

  /** At start-up: clean up after an interrupted change, and say which addons won't run and why. */
  async function start() {
    const items = await db.addons.find({});
    if (await exists(join(cfg.dir, STAGING))) await locked(async () => pruneStore(cfg.dir)).catch((e) => { if (!(e instanceof AddonError)) throw e; });
    for (const a of items) {
      const { status } = await statusOf(a);
      const why = ({ missing: "its files are gone", changed: "its files were changed since it was installed", incompatible: `it needs addon API ${a.manifest.openshop}, this is ${ADDON_API_VERSION}`, halted: "it kept crashing", waiting: "its settings aren't complete" } as Record<string, string>)[status];
      if (why) console.warn(`Addon ${a.id} ${a.manifest.version} isn't running: ${why}.`);
    }
    await deliveries.start();
  }
  async function close() { const done = deliveries.close(); await runtime.close(); await done; }

  const filesAreRight = async (a: Addon) => (await runtime.filesOf(a)).status === "ok";
  return { folderOf, indexes, useTheme, setSlots, shopAction, themeSource: async (id: string) => { const a = await need(id); return { id: a.id, manifest: a.manifest, dir: folderOf(id) }; }, filesAreRight, views, inLists, press, action, inCheckout, askCheckout: runtime.callCheckout, writeLog: log.write, list, get, review, install, uninstall, eraseKept, enable, disable, settings: settingsView, saveSettings, log: (id: string) => log.read(id, 200), deliveries, start, close };
}
export type Addons = ReturnType<typeof createAddons>;

/** A rename, or a copy when a linked folder (developer mode) is on another disk. */
async function move(from: string, to: string) {
  try { await rename(from, to); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== "EXDEV") throw e; await cp(from, to, { recursive: true }); await rm(from, { recursive: true, force: true }); }
}
