// What happens in the shop, told to the addons that asked for it. An event becomes one delivery per addon, stored
// together with the change it is about, so it can't get lost; addons/deliveries.ts hands deliveries over until they
// succeed. Events only say what happened to which record: an addon that may read the record gets it fresh.
import { randomUUID } from "node:crypto";
import type { BatchOp, DataStore } from "@openshop/db";
import type { EventType } from "@openshop/addons";
import { activityId } from "./activity.ts";
import type { AddonDelivery } from "./addons/types.ts";
import { CONFIG } from "./config.ts";
import type { Db } from "./types.ts";

/** `by`: who caused it. An addon isn't told about its own changes, so it can't keep itself busy. */
export interface ShopEvent { type: EventType; data: Record<string, unknown>; by?: string }

/** The steps that store an event, to go in the same batch as the change. */
export async function eventOps(db: Db, event: ShopEvent, now = new Date()): Promise<BatchOp[]> {
  const addons = (await db.addons.find({ enabled: true })).filter((a) => a.manifest.events?.includes(event.type) && `addon:${a.id}` !== event.by);
  const eventId = randomUUID(), at = now.toISOString();
  return addons.map((a) => ({ op: "insert", collection: "addon_deliveries", doc: { id: activityId(at), addonId: a.id, eventId, type: event.type, data: event.data, at, state: "pending", attempts: 0, nextAt: at, error: null, doneAt: null } satisfies AddonDelivery }));
}

const listeners = new WeakMap<DataStore, () => void>();
/** Called in this process when there is something to hand over (other processes look every few seconds). */
export const onEvents = (db: Db, fn: () => void) => { listeners.set(db.store, fn); };
export const eventsStored = (db: Db) => { listeners.get(db.store)?.(); };

/** For changes that can't share a batch. Never fails the change itself. */
export async function emit(db: Db, event: ShopEvent): Promise<void> {
  try { const ops = await eventOps(db, event); if (ops.length) { await db.store.batch(ops); eventsStored(db); } }
  catch (e) { console.error(`event ${event.type} not stored`, e); }
}

// An import or a bulk edit changes thousands of products: they are collected for a moment and told together.
const changed = new WeakMap<DataStore, { timer: NodeJS.Timeout; by: Map<string, Set<string>> }>();
export function productChanged(db: Db, id: string, by: string): void {
  let c = changed.get(db.store);
  if (!c) { c = { timer: setTimeout(() => void flushProducts(db), CONFIG.addons.events.productWindowMs), by: new Map() }; c.timer.unref(); changed.set(db.store, c); }
  let ids = c.by.get(by);
  if (!ids) c.by.set(by, (ids = new Set()));
  ids.add(id);
}
export async function flushProducts(db: Db): Promise<void> {
  const c = changed.get(db.store);
  if (!c) return;
  clearTimeout(c.timer);
  changed.delete(db.store);
  for (const [by, ids] of c.by) {
    const all = [...ids];
    for (let i = 0; i < all.length; i += CONFIG.addons.events.productsPerEvent) await emit(db, { type: "product.changed", data: { productIds: all.slice(i, i + CONFIG.addons.events.productsPerEvent) }, by });
  }
}
