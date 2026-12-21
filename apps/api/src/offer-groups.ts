// "Only one of these": groups of offers of which an order gets one. The offers hold the ids of their groups; this is the
// screen where a group and everything in it is seen at once.
import type { FastifyInstance, FastifyReply } from "fastify";
import { BatchError, type BatchOp } from "@openshop/db";
import { LIMITS, MAX_COMBINATIONS, discountState, worstCase } from "@openshop/pricing";
import { audit } from "./audit.ts";
import type { PricingService } from "./pricing-service.ts";
import type { Db, OfferGroup } from "./types.ts";

const ids = { type: "array", maxItems: 1000, uniqueItems: true, items: { type: "string", maxLength: 64 } } as const, name = { type: "string", minLength: 1, maxLength: 80, pattern: "\\S" } as const;
const body = (properties: object, required: string[]) => ({ schema: { body: { type: "object", additionalProperties: false, required, properties } } });

export function registerOfferGroups(admin: FastifyInstance, { db, pricing }: { db: Db; pricing: PricingService }) {
  const view = { config: { perm: "discounts.view" as const } }, manage = { config: { perm: "discounts.manage" as const } };
  const list = async () => {
    const [groups, offers] = await Promise.all([db.offerGroups.find({}, { sort: { name: 1 } }), db.discounts.find({}, { sort: { createdAt: 1 } })]), live = offers.filter((d) => d.status !== "archived");
    return {
      items: groups.map((g) => ({ id: g.id, name: g.name, version: g.version, offers: live.filter((d) => d.groupIds?.includes(g.id)).map((d) => ({ id: d.id, name: d.name, state: discountState({ ...d, usedCount: Number(d.usedCount) || 0 }, Date.now()) })) })),
      // How many combinations of offers one cart could have at worst. `most` is what is compared; beyond it, the best price isn't certain.
      combinations: { worst: worstCase(await pricing.candidates(), null, Date.now()), most: MAX_COMBINATIONS },
    };
  };
  const conflict = (reply: FastifyReply) => reply.code(409).send({ error: "This group or one of its offers was changed by someone else. Reload and try again.", code: "version_conflict" });

  /** Writes a group and its offers together, or nothing. */
  async function save(reply: FastifyReply, user: string, old: OfferGroup | null, next: { name: string; discountIds: string[] }) {
    const offers = await db.discounts.find({}), gone = next.discountIds.filter((id) => !offers.some((d) => d.id === id));
    if (gone.length) return reply.code(400).send({ error: "One of the offers doesn't exist any more. Reload and try again.", fields: [{ field: "discountIds", message: `unknown ids: ${gone.slice(0, 5).join(", ")}` }] });
    const id = old?.id ?? crypto.randomUUID(), at = new Date().toISOString();
    const change = offers.filter((d) => (d.groupIds ?? []).includes(id) !== next.discountIds.includes(d.id));
    const full = change.find((d) => next.discountIds.includes(d.id) && (d.groupIds ?? []).length >= LIMITS.ids.groups);
    if (full) return reply.code(400).send({ error: `"${full.name}" is already in ${LIMITS.ids.groups} groups.` });
    const ops: BatchOp[] = [
      old ? { op: "updateWhere", collection: "offer_groups", id, where: { version: old.version }, change: { set: { name: next.name.trim() }, inc: { version: 1 } } } : { op: "insert", collection: "offer_groups", doc: { id, name: next.name.trim(), createdAt: at, version: 1 } },
      ...change.map((d): BatchOp => ({ op: "updateWhere", collection: "discounts", id: d.id, where: { version: d.version ?? 1 }, change: { set: { groupIds: next.discountIds.includes(d.id) ? [...(d.groupIds ?? []), id] : (d.groupIds ?? []).filter((g) => g !== id), updatedAt: at }, inc: { version: 1 } } })),
    ];
    try { await db.store.batch(ops); } catch (e) { if (e instanceof BatchError) return conflict(reply); throw e; }
    const names = (list: typeof offers) => list.map((d) => d.name);
    await audit(db, user, old ? "update" : "create", "offer-group", id, old ? { name: old.name, offers: names(offers.filter((d) => d.groupIds?.includes(id))) } : undefined, { name: next.name.trim(), offers: names(offers.filter((d) => next.discountIds.includes(d.id))) });
    pricing.invalidate();
    return reply.code(old ? 200 : 201).send({ id, ...(await list()) });
  }

  admin.get("/api/offer-groups", view, list);
  admin.post("/api/offer-groups", { ...manage, ...body({ name, discountIds: ids }, ["name"]) }, async (req, reply) => { const b = req.body as { name: string; discountIds?: string[] }; return save(reply, req.userId ?? "unknown", null, { name: b.name, discountIds: b.discountIds ?? [] }); });
  admin.put<{ Params: { id: string } }>("/api/offer-groups/:id", { ...manage, ...body({ name, discountIds: ids, version: { type: "integer" } }, ["name", "discountIds", "version"]) }, async (req, reply) => {
    const g = await db.offerGroups.get(req.params.id), b = req.body as { name: string; discountIds: string[]; version: number };
    return !g ? reply.code(404).send({ error: "not found" }) : g.version !== b.version ? conflict(reply) : save(reply, req.userId ?? "unknown", g, b);
  });
  // Its offers stay, and go together again.
  admin.delete<{ Params: { id: string } }>("/api/offer-groups/:id", manage, async (req, reply) => {
    const g = await db.offerGroups.get(req.params.id);
    if (!g) return reply.code(404).send({ error: "not found" });
    const inside = (await db.discounts.find({})).filter((d) => d.groupIds?.includes(g.id));
    try { await db.store.batch([{ op: "delete", collection: "offer_groups", id: g.id }, ...inside.map((d): BatchOp => ({ op: "updateWhere", collection: "discounts", id: d.id, where: { version: d.version ?? 1 }, change: { set: { groupIds: d.groupIds.filter((x) => x !== g.id) }, inc: { version: 1 } } }))]); }
    catch (e) { if (e instanceof BatchError) return conflict(reply); throw e; }
    await audit(db, req.userId ?? "unknown", "delete", "offer-group", g.id, { name: g.name, offers: inside.map((d) => d.name) });
    pricing.invalidate();
    return list();
  });
}
