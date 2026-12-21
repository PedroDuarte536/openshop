import { activityId } from "../activity.ts";
import { CONFIG } from "../config.ts";
import type { Db } from "../types.ts";
import type { AddonLogEntry } from "./types.ts";

const L = CONFIG.addons.log;

/** What each addon says and what happens to it, for the owner and the addon's developer. The newest lines are kept. */
export function createAddonLog(db: Db) {
  const minutes = new Map<string, { minute: number; n: number }>();
  const written = new Map<string, number>();
  async function write(addonId: string, level: AddonLogEntry["level"], message: string, source: AddonLogEntry["source"] = "openshop") {
    // An addon that writes in a loop must not fill the database.
    if (source === "addon") {
      const minute = Math.floor(Date.now() / 60_000), m = minutes.get(addonId);
      const n = m?.minute === minute ? m.n + 1 : 1;
      minutes.set(addonId, { minute, n });
      if (n > L.perMinute) return;
      if (n === L.perMinute) message = "(more lines in this minute were left out)";
    }
    const at = new Date().toISOString();
    try {
      await db.addonLog.insert({ id: activityId(at), addonId, at, level, source, message: message.slice(0, L.maxLength) });
      const n = (written.get(addonId) ?? 0) + 1;
      written.set(addonId, n % 50);
      if (n >= 50) { const [last] = await db.addonLog.find({ addonId }, { sort: { id: -1 }, skip: L.keep, limit: 1 }); if (last) await db.addonLog.deleteWhere({ addonId, id: { $lte: last.id } }); }
    } catch (e) { console.error("addon log write failed", e); }
  }
  const read = (addonId: string, limit: number) => db.addonLog.find({ addonId }, { sort: { id: -1 }, limit });
  return { write, read };
}
export type AddonLog = ReturnType<typeof createAddonLog>;
