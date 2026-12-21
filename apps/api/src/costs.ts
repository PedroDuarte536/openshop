// What orders can cost on top of their products: delivery, gift wrapping and so on. Addons add them, and each has a tag
// ("delivery", "delivery.express"). Offers, reports and orders only know the tag, so an offer on delivery outlives the
// addon that delivers. The list fills itself, and keeps what isn't added any more as long as an offer or an order had it.
import type { FastifyInstance } from "fastify";
import { DuplicateKeyError } from "@openshop/db";
import { discountState, type Discount } from "@openshop/pricing";
import type { AddonManifest, ChargeOption } from "@openshop/addons";
import { audit } from "./audit.ts";
import type { PricingService } from "./pricing-service.ts";
import type { Addon } from "./addons/types.ts";
import type { CostDoc, Db, DiscountDoc, OrderCharge } from "./types.ts";

export interface CostNow { tag: string; title: string; options: ChargeOption[]; addons: { id: string; name: string }[] }
const taking = (a: Pick<Addon, "enabled" | "active" | "manifest">) => !!a.enabled && !!a.active && !!a.manifest.checkout?.charges?.length;
const mergeOptions = (a: ChargeOption[], b: ChargeOption[]) => [...b, ...a.filter((x) => !b.some((y) => y.id === x.id))];

/** What the addons that are on can add right now. `without`: as if this addon weren't there. */
export async function costsNow(db: Db, without?: string): Promise<CostNow[]> {
  const out = new Map<string, CostNow>();
  for (const a of await db.addons.find({ enabled: true }, { sort: { installedAt: 1 } })) {
    if (!taking(a) || a.id === without) continue;
    for (const c of a.manifest.checkout!.charges!) {
      const cur = out.get(c.kind) ?? { tag: c.kind, title: c.title, options: [], addons: [] };
      cur.options = mergeOptions(cur.options, a.chargeOptions?.[c.kind] ?? c.options ?? []);
      cur.addons.push({ id: a.id, name: a.manifest.name });
      out.set(c.kind, cur);
    }
  }
  return [...out.values()];
}
/** Tags the owner joined: "shipping" counts as "delivery". */
export const joinsOf = async (db: Db): Promise<Map<string, string>> => new Map((await db.costs.find({})).filter((c) => c.joinedTo).map((c) => [c.id, c.joinedTo!]));
export const canonical = (tag: string, joins: Map<string, string>) => { const [kind, option] = tag.split("."), to = joins.get(kind) ?? kind; return option ? `${to}.${option}` : to; };
export const tagOf = (c: Pick<OrderCharge, "kind" | "option">) => (c.option ? `${c.kind}.${c.option}` : c.kind);

/** An offer on costs that nothing adds right now. With known options, one that isn't among them doesn't exist either. */
export function resting(d: Pick<Discount, "target">, now: CostNow[], joins: Map<string, string>): boolean {
  if (d.target.type !== "costs") return false;
  return !d.target.tags.some((t) => {
    const [kind, option] = canonical(t, joins).split("."), there = now.filter((c) => canonical(c.tag, joins) === kind);
    return there.length > 0 && (!option || there.some((c) => !c.options.length || c.options.some((o) => o.id === option)));
  });
}

/** "Delivery, express" for "delivery.express", as the shop knows it. */
export async function costTitles(db: Db): Promise<(tag: string) => string> {
  const docs = new Map((await db.costs.find({})).map((c) => [c.id, c]));
  return (tag) => { const [kind, option] = tag.split("."), c = docs.get(kind), o = option && (c?.options.find((x) => x.id === option)?.title ?? option.replaceAll("-", " ")); return `${c?.title ?? kind.replaceAll("-", " ")}${o ? `, ${o.toLowerCase()}` : ""}`; };
}

/** Keeps the list up to date with what addons add. */
export async function rememberCosts(db: Db): Promise<void> {
  for (const c of await costsNow(db)) {
    const old = await db.costs.get(c.tag), set = { title: c.title, options: mergeOptions(old?.options ?? [], c.options).slice(0, 200), addonName: c.addons.map((a) => a.name).join(", ") };
    if (!old) { try { await db.costs.insert({ id: c.tag, ...set, joinedTo: null, orderedAt: null }); } catch (e) { if (!(e instanceof DuplicateKeyError)) throw e; } }
    else if (JSON.stringify([old.title, old.options, old.addonName]) !== JSON.stringify([set.title, set.options, set.addonName])) await db.costs.update(c.tag, set);
  }
}
/** An order had these: they stay in the list, with options that were never announced. */
export async function rememberOrdered(db: Db, charges: OrderCharge[]): Promise<void> {
  for (const c of charges) {
    const doc = await db.costs.get(c.kind), known = !c.option || doc?.options.some((o) => o.id === c.option);
    if (doc && (!doc.orderedAt || !known)) await db.costs.update(c.kind, { orderedAt: doc.orderedAt ?? new Date().toISOString(), ...(known ? {} : { options: [...doc.options, { id: c.option!, title: c.label }].slice(0, 200) }) });
  }
}

/** Reads what an addon's chargeOptions() answered. */
export function readChargeOptions(m: Pick<AddonManifest, "checkout">, raw: unknown): Record<string, ChargeOption[]> {
  const bad = (what: string): never => { throw new Error(`chargeOptions() answered something that isn't possible: ${what}`); };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return bad('it must be an object like { delivery: [{ id: "express", title: "Express" }] }');
  const out: Record<string, ChargeOption[]> = {};
  for (const [kind, list] of Object.entries(raw)) {
    if (!m.checkout?.charges?.some((c) => c.kind === kind)) bad(`the manifest has no charge of the kind "${kind}"`);
    if (!Array.isArray(list) || list.length > 100) bad(`${kind} must be a list of at most 100 options`);
    out[kind] = (list as unknown[]).map((o) => {
      const { id, title } = (o ?? {}) as Record<string, unknown>;
      if (typeof id !== "string" || !OPTION.test(id)) return bad(`${kind} has an option with the id ${JSON.stringify(id)} (lower-case letters, digits and dashes)`);
      if (typeof title !== "string" || !title.trim() || title.length > 80) return bad(`${kind}.${id} needs a title of at most 80 characters`);
      return { id, title: title.trim() };
    });
    if (new Set(out[kind].map((o) => o.id)).size !== out[kind].length) bad(`${kind} has the same option twice`);
  }
  return out;
}
export const OPTION = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** Offers that name exactly this cost. */
const offersOn = (offers: DiscountDoc[], tag: string, joins: Map<string, string>) => offers.filter((d) => d.target.type === "costs" && d.target.tags.some((t) => canonical(tag, joins) === canonical(t, joins)));
/** The offers that would rest if this addon went. */
export async function restingWithout(db: Db, addonId: string): Promise<{ id: string; name: string; active: boolean }[]> {
  const joins = await joinsOf(db), now = await costsNow(db), then = await costsNow(db, addonId);
  return (await db.discounts.find({})).filter((d) => d.status !== "archived" && !resting(d, now, joins) && resting(d, then, joins)).map((d) => ({ id: d.id, name: d.name, active: d.status === "active" }));
}

export function registerCosts(admin: FastifyInstance, { db, pricing }: { db: Db; pricing: PricingService }) {
  const list = async () => {
    const [docs, now, joins, offers] = await Promise.all([db.costs.find({}, { sort: { id: 1 } }), costsNow(db), joinsOf(db), db.discounts.find({}, { sort: { createdAt: 1 } })]);
    const live = offers.filter((d) => d.status !== "archived"), since = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const orders = (await db.orders.find({ createdAt: { $gte: since } })).filter((o) => o.status !== "cancelled" && o.charges?.length);
    const last30 = (is: (c: OrderCharge) => boolean) => { const of = orders.map((o) => o.charges!.filter(is)).filter((c) => c.length), sum = (f: (c: OrderCharge) => number) => of.flat().reduce((n, c) => n + Math.round(f(c) * 100), 0) / 100; return { orders: of.length, amount: sum((c) => c.amount), given: sum((c) => (c.listAmount ?? c.amount) - c.amount) }; };
    const brief = (tag: string) => offersOn(live, tag, joins).map((d) => ({ id: d.id, name: d.name, state: discountState({ ...d, usedCount: Number(d.usedCount) || 0 }, Date.now()), resting: resting(d, now, joins) }));
    const named = new Set(live.flatMap((d) => (d.target.type === "costs" ? d.target.tags.map((t) => t.split(".")[0]) : [])));
    const all: CostDoc[] = [...docs, ...[...named].filter((t) => !docs.some((c) => c.id === t)).map((t) => ({ id: t, title: t.replaceAll("-", " "), options: [], addonName: "", joinedTo: null, orderedAt: null }))];
    return all.filter((c) => now.some((n) => n.tag === c.id) || named.has(c.id) || c.orderedAt || c.joinedTo || docs.some((d) => d.joinedTo === c.id)).map((c) => {
      const here = now.find((n) => n.tag === c.id), used = (id: string) => orders.some((o) => o.charges!.some((x) => x.kind === c.id && x.option === id));
      const options = c.options.filter((o) => here?.options.some((x) => x.id === o.id) || used(o.id) || live.some((d) => d.target.type === "costs" && d.target.tags.includes(`${c.id}.${o.id}`)));
      return {
        tag: c.id, title: c.title, addedBy: here?.addons ?? [], lastAddedBy: c.addonName || null, joinedTo: c.joinedTo, offers: c.joinedTo ? [] : brief(c.id), last30: last30((x) => x.kind === c.id),
        options: options.map((o) => ({ tag: `${c.id}.${o.id}`, title: o.title, now: !!here?.options.some((x) => x.id === o.id), offers: c.joinedTo ? [] : brief(`${c.id}.${o.id}`), last30: last30((x) => x.kind === c.id && x.option === o.id) })),
      };
    });
  };
  admin.get("/api/costs", { config: { perm: "discounts.view" } }, list);

  // Two addons can call the same thing differently. Joined tags count as one for offers and reports.
  admin.put<{ Params: { tag: string } }>("/api/costs/:tag", { config: { perm: "discounts.manage" }, schema: { body: { type: "object", additionalProperties: false, required: ["joinedTo"], properties: { joinedTo: { type: ["string", "null"], maxLength: 30 } } } } }, async (req, reply) => {
    const { joinedTo } = req.body as { joinedTo: string | null }, doc = await db.costs.get(req.params.tag), all = await db.costs.find({});
    if (!doc) return reply.code(404).send({ error: "not found" });
    if (joinedTo !== null) {
      const to = all.find((c) => c.id === joinedTo);
      if (!to || to.id === doc.id) return reply.code(400).send({ error: "Choose another cost from the list." });
      if (to.joinedTo) return reply.code(409).send({ error: `${to.title} (${to.id}) already counts as ${to.joinedTo}. Choose that one.` });
      if (all.some((c) => c.joinedTo === doc.id)) return reply.code(409).send({ error: `Others already count as ${doc.title} (${doc.id}). Separate them first.` });
    }
    await db.costs.update(doc.id, { joinedTo });
    await audit(db, req.userId ?? "unknown", "update", "cost", doc.id, { joinedTo: doc.joinedTo }, { joinedTo });
    pricing.invalidate();
    return list();
  });
}
