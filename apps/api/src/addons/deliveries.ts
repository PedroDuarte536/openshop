// Hands stored events over to addons, again and again until they succeed. An event can arrive twice (an addon may fail
// after doing its work), so handlers have to cope with that: every event has an id that stays the same.
import { DuplicateKeyError } from "@openshop/db";
import { instantToLocal } from "@openshop/pricing";
import { CONFIG } from "../config.ts";
import { onEvents } from "../events.ts";
import { getSettings } from "../settings.ts";
import type { Db } from "../types.ts";
import type { AddonLog } from "./log.ts";
import type { Runtime } from "./runtime.ts";
import type { Addon, AddonDelivery } from "./types.ts";

const E = CONFIG.addons.events, LEASE = CONFIG.addons.runtime.eventMs + CONFIG.addons.runtime.startMs + 30_000;

/** `becameReady`: called for an addon that could run but hasn't been started since it was turned on (its files were put right, its key is back). */
export function createDeliveries(db: Db, runtime: Runtime, log: AddonLog, becameReady: (id: string) => Promise<unknown>) {
  const busy = new Map<string, number>();
  let timer: NodeJS.Timeout | undefined, closed = false, lastPrune = 0;
  let round: Promise<void> | null = null, again = false;
  const inFlight = new Set<Promise<void>>(), ids = new Set<string>();

  async function one(a: Addon, d: AddonDelivery) {
    const now = Date.now();
    // Whoever moves nextAt has it. If this server dies, it is due again when the time has passed.
    const mine = await db.addonDeliveries.updateWhere(d.id, { state: "pending", nextAt: d.nextAt }, { set: { nextAt: new Date(now + LEASE).toISOString() }, inc: { attempts: 1 } });
    if (!mine) return;
    try {
      await runtime.callEvent(a, { id: d.eventId, type: d.type, at: d.at, attempt: mine.attempts, data: d.data });
      await db.addonDeliveries.updateWhere(d.id, {}, { set: { state: "done", doneAt: new Date().toISOString(), error: null } });
    } catch (e) {
      if (closed) { await db.addonDeliveries.updateWhere(d.id, {}, { set: { nextAt: d.nextAt }, inc: { attempts: -1 } }); return; }
      const wait = E.retryMs[mine.attempts - 1], message = (e as Error).message.slice(0, 1000);
      await db.addonDeliveries.updateWhere(d.id, {}, { set: { error: message, ...(wait === undefined ? { state: "failed" } : { nextAt: new Date(Date.now() + wait).toISOString() }) } });
      await log.write(a.id, wait === undefined ? "error" : "warn", `${d.type} failed (attempt ${mine.attempts}): ${message}${wait === undefined ? " It won't be tried again by itself." : ""}`);
    }
  }

  /** Hourly and daily events: the id names the hour or day, so however many servers there are, there is one. */
  async function clock(addons: Addon[]) {
    const now = new Date();
    for (const type of ["time.hourly", "time.daily"] as const) {
      const of = addons.filter((a) => a.manifest.events?.includes(type));
      if (!of.length) continue;
      const slot = type === "time.hourly" ? now.toISOString().slice(0, 13) : instantToLocal(now.getTime(), (await getSettings(db)).timezone).slice(0, 10);
      for (const a of of) {
        const id = `${type}:${slot}:${a.id}`, at = now.toISOString();
        if (await db.addonDeliveries.get(id)) continue;
        try { await db.addonDeliveries.insert({ id, addonId: a.id, eventId: `${type}:${slot}`, type, data: { slot }, at, state: "pending", attempts: 0, nextAt: at, error: null, doneAt: null }); }
        catch (e) { if (!(e instanceof DuplicateKeyError)) throw e; }
      }
    }
  }

  async function look() {
    const on = (await db.addons.find({ enabled: true })).filter((a) => !(a.pausedUntil && Date.parse(a.pausedUntil) > Date.now()));
    for (const a of on) if (!a.active && a.setUp && (await runtime.statusOf(a)).status === "on") await becameReady(a.id);
    const addons = on.filter((a) => a.manifest.events?.length);
    await clock(addons);
    for (const a of addons) {
      const free = E.concurrency - (busy.get(a.id) ?? 0);
      if (free <= 0) continue;
      const due = await db.addonDeliveries.find({ addonId: a.id, state: "pending", nextAt: { $lte: new Date().toISOString() } }, { sort: { nextAt: 1 }, limit: free });
      // Events of an addon that can't run now wait for it; they aren't attempts.
      if (!due.length || (await runtime.statusOf(a)).status !== "on") continue;
      for (const d of due) {
        busy.set(a.id, (busy.get(a.id) ?? 0) + 1);
        ids.add(d.id);
        const p: Promise<void> = one(a, d).catch((e) => { if (!closed) console.error("addon event failed", e); }).finally(() => { busy.set(a.id, (busy.get(a.id) ?? 1) - 1); inFlight.delete(p); ids.delete(d.id); if (!closed) wake(); });
        inFlight.add(p);
      }
    }
    if (Date.now() - lastPrune > 3600_000) {
      lastPrune = Date.now();
      const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
      await db.addonDeliveries.deleteWhere({ state: "done", at: { $lt: ago(E.keepDoneMs) } });
      await db.addonDeliveries.deleteWhere({ at: { $lt: ago(E.keepFailedMs) } });
    }
  }
  /** Looks now; if a look is under way, once more after it. */
  function wake(): void {
    if (closed) return;
    if (round) { again = true; return; }
    round = (async () => { do { again = false; await look(); } while (again && !closed); })().catch((e) => { if (!closed) console.error("addon events", e); }).finally(() => { round = null; });
  }

  async function start() {
    onEvents(db, wake);
    timer = setInterval(wake, E.pollMs);
    timer.unref();
    wake();
  }
  /** Waits for what is running (the caller ends the addons' processes, so that is quick). */
  async function close() { closed = true; clearInterval(timer); await round; await Promise.all([...inFlight]); }

  const list = async (addonId: string) => ({
    counts: Object.fromEntries(await Promise.all((["pending", "failed", "done"] as const).map(async (state) => [state, await db.addonDeliveries.count({ addonId, state })]))) as Record<AddonDelivery["state"], number>,
    items: [...(await db.addonDeliveries.find({ addonId, state: "failed" }, { sort: { at: -1 }, limit: 50 })), ...(await db.addonDeliveries.find({ addonId, state: "pending" }, { sort: { at: -1 }, limit: 50 })), ...(await db.addonDeliveries.find({ addonId, state: "done" }, { sort: { at: -1 }, limit: 20 }))],
  });
  /** Tries failed and waiting events now. */
  async function retry(addonId: string) {
    const now = new Date().toISOString();
    let n = 0;
    for (const state of ["failed", "pending"] as const) for (const d of await db.addonDeliveries.find({ addonId, state, ...(state === "pending" ? { attempts: { $gt: 0 }, error: { $ne: null } } : {}) }, { limit: 1000 })) {
      if (ids.has(d.id)) continue; // running right now
      if (await db.addonDeliveries.updateWhere(d.id, { state, nextAt: d.nextAt }, { set: { state: "pending", nextAt: now, attempts: 0 } })) n++;
    }
    wake();
    return n;
  }
  return { start, close, wake, list, retry };
}
export type Deliveries = ReturnType<typeof createDeliveries>;
