// Runs addons: starts an addon's process when it is needed and ends it when it isn't, answers what it asks for, and
// keeps it off when its files were changed, its settings are incomplete, or it keeps crashing.
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { addonViews, isCompatible, missingSettings, withDefaults, type AddonManifest, type EventType, type Values } from "@openshop/addons";
import { CONFIG } from "../config.ts";
import type { Db } from "../types.ts";
import { contentsOf, dependencyContents } from "./files.ts";
import type { AddonLog } from "./log.ts";
import { addonFetch, type AddonRequest } from "./network.ts";
import { AddonFailure, AddonProcess, type Answer, type Caller, type CallInput, type ShopVisitor } from "./process.ts";
import type { Vault } from "./secrets.ts";
import type { ShopAccess } from "./shop.ts";
import type { Storage } from "./storage.ts";
import { AddonError, refuse, type Addon, type AddonConfig, type AddonState, type AddonStatus } from "./types.ts";

const R = CONFIG.addons.runtime;
/** The addon's own words are quoted; what happened to it is told. */
export const saysOf = (name: string, e: unknown) => (e instanceof AddonFailure && e.kind !== "threw" ? `${name}: ${e.message}` : `${name} says: ${(e as Error).message}`);
const exists = async (p: string) => !!(await lstat(p).catch(() => null));

/** Settings and secrets to use instead of the saved ones: what the owner is about to save, while the addon checks it. */
export interface Candidate { values: Values; secrets: Record<string, string | null> }
interface Running { process: Promise<AddonProcess>; version: string; crashes: number[] }

/** `checkoutChanged`: an addon says that its prices or options aren't what they were. */
export interface RuntimeDeps { db: Db; cfg: AddonConfig; storage: Storage; shop: ShopAccess; vault: Vault; log: AddonLog; checkoutChanged: (id: string) => Promise<void> }
export function createRuntime({ db, cfg, storage, shop, vault, log, checkoutChanged }: RuntimeDeps) {
  const running = new Map<string, Running>();
  let closed = false;

  // ---------------------------------------------------------------- may it run?
  async function filesOf(a: Addon): Promise<{ status: "ok" | "changed" | "missing" | "incompatible"; edited: boolean }> {
    const dir = join(cfg.dir, a.id);
    if (!(await exists(dir))) return { status: "missing", edited: false };
    let edited = true;
    try { edited = (await contentsOf(dir, cfg.developerMode)).fingerprint !== a.fingerprint || (await dependencyContents(dir)) !== a.dependenciesFingerprint; }
    catch (e) { if (!(e instanceof AddonError)) throw e; }
    if (edited && !cfg.developerMode) return { status: "changed", edited };
    return { status: isCompatible(a.manifest) ? "ok" : "incompatible", edited };
  }
  /** Secrets this server can open. */
  async function usableSecrets(id: string, state: AddonState | null): Promise<Set<string>> {
    const out = new Set<string>();
    for (const [name, s] of Object.entries(state?.secrets ?? {})) if ((await vault.open(id, name, s.sealed)) !== null) out.add(name);
    return out;
  }
  async function statusOf(a: Addon): Promise<{ status: AddonStatus; edited: boolean; missing: string[] }> {
    const f = await filesOf(a);
    if (f.status !== "ok") return { status: f.status, edited: f.edited, missing: [] };
    if (a.manifest.type !== "extension") return { status: a.enabled ? "on" : "installed", edited: f.edited, missing: [] };
    const state = await db.addonState.get(a.id);
    const missing = missingSettings(a.settings ?? [], state?.values ?? {}, await usableSecrets(a.id, state));
    return { status: !a.enabled ? "off" : a.halted ? "halted" : missing.length ? "waiting" : "on", edited: f.edited, missing };
  }

  // ---------------------------------------------------------------- what it may ask for
  function answers(m: AddonManifest, candidate?: Candidate, settingsOf?: Addon["settings"]): Answer {
    const state = () => db.addonState.get(m.id);
    const secret = async (name: string): Promise<string> => {
      const field = settingsOf?.find((f) => f.key === name && f.type === "secret");
      if (!field) throw refuse(`The settings have no secret called "${name}"`, "invalid");
      if (candidate && name in candidate.secrets) { const v = candidate.secrets[name]; if (v === null) throw refuse(`"${field.title}" is empty`, "missing_secret"); return v; }
      const s = (await state())?.secrets[name], v = s ? await vault.open(m.id, name, s.sealed) : null;
      if (v === null) throw refuse(`"${field.title}" ${s ? "can't be opened on this server and has to be typed again" : "is empty"}`, "missing_secret");
      return v;
    };
    return async (op, args) => {
      const [a, b, c, d] = args;
      const [area, name] = op.split(".");
      switch (area) {
        case "log": await log.write(m.id, a === "warn" || a === "error" ? a : "info", String(b), "addon"); return null;
        case "settings": return withDefaults(settingsOf ?? [], candidate?.values ?? (await state())?.values ?? {});
        case "secrets":
          if (!m.capabilities?.secrets?.includes("read")) throw refuse('Reading secrets needs "read" in capabilities.secrets. To use one in a request, write {{secret:name}} instead', "forbidden");
          return secret(String(a));
        case "fetch": return addonFetch(String(a), (b ?? {}) as AddonRequest, m.capabilities?.network ?? [], secret, cfg.network);
        case "data": if (name === "batch") return storage.data.batch(m, a); if (Object.hasOwn(storage.data, name)) return (storage.data[name as "insert"] as (...x: unknown[]) => unknown)(m, a, b, c, d); break;
        case "checkout": if (name === "changed" && m.checkout) { await checkoutChanged(m.id); return null; } break;
        case "fields": if (Object.hasOwn(storage.fields, name)) return (storage.fields[name as "get"] as (...x: unknown[]) => unknown)(m, a, b, c); break;
        case "orders": case "products": case "customers": { const s = shop[area] as Record<string, (...x: unknown[]) => unknown>; if (Object.hasOwn(s, name)) return s[name](m, a, b); break; }
      }
      throw refuse(`Addons can't ask for "${op}"`, "invalid");
    };
  }

  // ---------------------------------------------------------------- starting and calling
  const output = (id: string) => (level: "info" | "error", line: string) => { void log.write(id, level, line, "addon"); };

  /** The addon's process, started if needed, and always the installed version (another server may have upgraded it). */
  async function processOf(a: Addon): Promise<AddonProcess> {
    if (closed) throw new AddonFailure("The server is stopping", "stopped");
    // While someone writes an addon, an edited file has to take effect at once.
    const version = `${a.fingerprint}${a.manifest.version}${cfg.developerMode ? (await contentsOf(join(cfg.dir, a.id), true)).fingerprint : ""}`;
    const cur = running.get(a.id);
    if (cur && cur.version === version) { const p = await cur.process.catch(() => null); if (p?.alive) return p; }
    if (cur && cur.version !== version) await stop(a.id);
    // Someone else may have started it while we waited. From here to `running.set` nothing is awaited.
    const again = running.get(a.id);
    if (again && again !== cur && again.version === version) return again.process;
    const entry: Running = { version, crashes: cur?.version === version ? cur.crashes : [], process: AddonProcess.start(join(cfg.dir, a.id), a.manifest.main!, output(a.id)) };
    running.set(a.id, entry);
    try {
      const p = await entry.process;
      void p.ended.then(({ expected, reason }) => { if (!expected && !closed) return crashed(a, entry, reason); return undefined; });
      return p;
    } catch (e) { await crashed(a, entry, (e as Error).message); throw e; }
  }
  async function crashed(a: Addon, entry: Running, reason: string) {
    const now = Date.now();
    entry.crashes = [...entry.crashes.filter((t) => now - t < R.crashWindowMs), now];
    await log.write(a.id, "error", `The addon stopped unexpectedly: ${reason}`);
    if (entry.crashes.length < R.maxCrashes) return;
    entry.crashes = [];
    await db.addons.updateWhere(a.id, { fingerprint: a.fingerprint }, { set: { halted: { at: new Date(now).toISOString(), reason } } });
    await log.write(a.id, "error", `It stopped ${R.maxCrashes} times within ${R.crashWindowMs / 60_000} minutes, so it stays off until you start it again.`);
  }
  async function stop(id: string) {
    const r = running.get(id);
    if (!r) return;
    running.delete(id);
    await (await r.process.catch(() => null))?.stop();
  }

  const info = (m: AddonManifest) => ({ id: m.id, version: m.version });
  async function callHook(a: Addon, hook: string, input: unknown, opts: { timeoutMs?: number; candidate?: Candidate } = {}): Promise<unknown> {
    const p = await processOf(a);
    if (!p.hooks.includes(hook)) return undefined;
    return p.call({ hook, input, info: info(a.manifest) }, answers(a.manifest, opts.candidate, a.settings), opts.timeoutMs ?? R.hookMs);
  }
  async function callEvent(a: Addon, event: { id: string; type: EventType; at: string; attempt: number; data: unknown }): Promise<void> {
    const p = await processOf(a);
    await p.call({ event: event.type, input: event, info: info(a.manifest) }, answers(a.manifest, undefined, a.settings), R.eventMs);
  }
  /** What a page of the addon asks its own code to do. */
  async function callAction(a: Addon, action: string, input: unknown, caller: Caller): Promise<unknown> {
    const p = await processOf(a);
    return p.call({ action, input, caller, info: info(a.manifest) }, answers(a.manifest, undefined, a.settings), R.actionMs);
  }
  /** What one of its blocks in the shop asks its own code. */
  async function callShopAction(a: Addon, shopAction: string, input: unknown, visitor: ShopVisitor): Promise<unknown> {
    const p = await processOf(a);
    return p.call({ shopAction, input, caller: visitor, info: info(a.manifest) }, answers(a.manifest, undefined, a.settings), R.shopActionMs);
  }
  /** What its steps in the checkout ask and what it adds to the total. The answer is checked by whoever asks. */
  async function callCheckout(a: Addon, input: unknown): Promise<unknown> {
    const p = await processOf(a);
    return p.call({ checkout: true, input, info: info(a.manifest) }, answers(a.manifest, undefined, a.settings), CONFIG.checkout.addonMs);
  }
  /** Which options its charges have with the settings as they are. Null: it doesn't say. */
  async function callChargeOptions(a: Addon): Promise<unknown> {
    const p = await processOf(a);
    return p.options ? p.call({ options: true, input: {}, info: info(a.manifest) }, answers(a.manifest, undefined, a.settings), R.configureMs) : null;
  }
  /**
   * Starts a package that isn't in place yet, checks that its code loads and handles what the manifest says, and runs
   * its hooks there. The process ends afterwards.
   */
  async function tryOut(dir: string, m: AddonManifest, settings: Addon["settings"], hooks: { hook: string; input: unknown }[]) {
    const p = await AddonProcess.start(dir, m.main!, output(m.id)).catch((e: Error) => { throw new AddonError("The addon's code doesn't start. Nothing was installed.", "addon_failed", 422, [{ path: m.main!, message: e.message.replaceAll(`${dir}/`, "") }]); });
    try {
      const missing = (m.events ?? []).filter((e) => !p.events.includes(e));
      const absent = [...new Set([...addonViews(m).flatMap((v) => v.actions ?? []), ...(m.backoffice?.buttons ?? []).flatMap((b) => b.action ?? [])])].filter((x) => !p.actions.includes(x));
      const issues = [...missing.map((e) => ({ path: "events", message: `${m.main} has no handler for "${e}"` })), ...absent.map((x) => ({ path: "backoffice", message: `${m.main} has no action "${x}"` })), ...(m.storefront?.actions ?? []).filter((x) => !p.shopActions.includes(x)).map((x) => ({ path: "storefront.actions", message: `${m.main} has no shopAction "${x}"` })), ...(m.checkout && !p.checkout ? [{ path: "checkout", message: `${m.main} has no function "checkout"` }] : [])];
      if (issues.length) throw new AddonError("This addon has mistakes its developer needs to fix.", "invalid_manifest", 400, issues);
      for (const h of hooks) {
        if (!p.hooks.includes(h.hook)) continue;
        try { await p.call({ ...h, info: info(m) } satisfies CallInput, answers(m, undefined, settings), R.hookMs); }
        catch (e) { throw new AddonError(saysOf(m.name, e), "addon_failed", 422, [{ path: h.hook, message: (e as Error).message }]); }
      }
    } finally { await p.stop(); }
  }

  // Addons with nothing to do don't need to keep a process.
  const idle = setInterval(() => {
    for (const [id, r] of running) void r.process.then((p) => { if (p.alive && !p.busy && Date.now() - p.lastUsed > R.idleMs) return stop(id); return undefined; }, () => undefined);
  }, 30_000);
  idle.unref();
  async function close() { closed = true; clearInterval(idle); await Promise.all([...running.keys()].map(stop)); }

  return { filesOf, statusOf, usableSecrets, callHook, callEvent, callAction, callShopAction, callCheckout, callChargeOptions, tryOut, stop, close, isRunning: (id: string) => running.has(id) };
}
export type Runtime = ReturnType<typeof createRuntime>;
