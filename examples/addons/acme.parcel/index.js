// A complete addon: a step and a price in the checkout, settings with a secret, a hook for each moment of its life,
// events, its own table, values on orders and products, and pages in the backoffice. Every function gets `ctx`, which is all it can use to reach the shop and the
// outside world.
import ms from "ms";

const API = "http://localhost:4010/v1";
const OPEN = ["label created", "collected", "on its way"];
// OpenShop puts the key in. The addon itself never sees it.
const call = async (ctx, path, options = {}) => {
  const r = await ctx.fetch(API + path, { ...options, headers: { authorization: "Bearer {{secret:apiKey}}", ...options.headers } });
  if (r.status === 401) throw new Error("Acme doesn't know this API key");
  if (!r.ok && r.status !== 404) throw new Error(`Acme answered ${r.status}`);
  return r.json();
};
const setState = (ctx, id, orderId, state) => ctx.data.batch([{ op: "update", collection: "shipments", id, patch: { state } }, { op: "setFields", record: "order", id: orderId, values: { state } }]);

/** What Acme asks for this parcel. When Acme doesn't answer, the price the owner chose for that; without one, nobody can order. */
async function ratesFor(ctx, { country, postcode }, grams) {
  try { return (await call(ctx, "/rates", { method: "POST", body: JSON.stringify({ country, postcode, grams }), timeoutMs: 5000 })).rates; }
  catch (e) {
    const { priceWithoutAcme } = await ctx.settings.get();
    if (priceWithoutAcme === undefined) throw e;
    await ctx.log.warn(`Acme didn't answer (${e.message}), so delivery costs what the settings say.`);
    return [{ service: "standard", title: "Standard", days: "2 to 4 days", cents: Math.round(priceWithoutAcme * 100) }];
  }
}

/** The weight of everything in the order, from the weights staff entered on the products. 0 if one is missing. */
async function gramsOf(ctx, order) {
  let total = 0;
  for (const l of order.lines) { const weight = (await ctx.fields.get("product", l.productId))?.weight; if (!weight) return 0; total += weight * l.qty; }
  return total;
}

/** For a new order and for the button on its page. Acme makes one shipment per idempotency-key, so asking twice is safe. */
async function ship(ctx, order) {
  const { boxes, insurance, note, ...settings } = await ctx.settings.get(), chosen = order.answers?.find((a) => a.step === "delivery")?.values;
  const service = chosen?.service ?? settings.service;
  const items = order.lines.reduce((n, l) => n + l.qty, 0), box = (boxes ?? []).filter((b) => b.maxItems >= items).sort((a, b) => a.maxItems - b.maxItems)[0]?.name;
  const s = await call(ctx, "/shipments", { method: "POST", headers: { "idempotency-key": order.id }, body: JSON.stringify({ orderId: order.id, to: order.customer.name, box, service, insured: insurance, note: chosen?.note ?? note, country: order.delivery?.country, grams: await gramsOf(ctx, order) }) });
  if (!(await ctx.data.collection("shipments").get(s.id))) {
    // Both or neither: a shipment in the table always has its number on the order.
    await ctx.data.batch([
      { op: "insert", collection: "shipments", doc: { id: s.id, orderId: order.id, to: order.customer.name, state: "label created", box: box ?? null, createdAt: new Date().toISOString() } },
      { op: "setFields", record: "order", id: order.id, values: { shipmentId: s.id, state: "label created" } },
    ]);
  }
  return s.id;
}
async function cancel(ctx, orderId) {
  const own = await ctx.fields.get("order", orderId);
  if (!own?.shipmentId || own.state === "cancelled") return null;
  await call(ctx, `/shipments/${own.shipmentId}`, { method: "DELETE" });
  await setState(ctx, own.shipmentId, orderId, "cancelled");
  return own.shipmentId;
}
async function track(ctx, shipments) {
  for (const s of shipments) { const now = await call(ctx, `/shipments/${s.id}`); if (now.state && now.state !== s.state) await setState(ctx, s.id, s.orderId, now.state); }
  return shipments.length;
}
const open = (ctx) => ctx.data.collection("shipments").find({ state: { $in: OPEN } }, { limit: 200 });

export default {
  async onInstall(ctx, { keptData }) { await ctx.log.info(keptData ? "Welcome back: your earlier shipments are still here." : "Ready. Fill in the settings to start."); },

  /** Runs before new settings are saved, with the new values. An error here is what the owner sees. */
  async onConfigure(ctx, { settings }) {
    await call(ctx, "/account");
    if (new Set((settings.boxes ?? []).map((b) => b.name)).size !== (settings.boxes ?? []).length) throw new Error("two boxes have the same name");
  },

  async onEnable(ctx) { await call(ctx, "/shops", { method: "POST", body: JSON.stringify({ name: (await ctx.settings.get()).senderEmail }) }); },
  async onDisable(ctx) { await call(ctx, `/shops?name=${encodeURIComponent((await ctx.settings.get()).senderEmail)}`, { method: "DELETE" }); },
  async onUninstall(ctx) { if ((await ctx.settings.get()).senderEmail) await this.onDisable(ctx); },

  /**
   * The checkout, told as it is now: what its step asks and what delivery costs. It is asked again after every answer, so
   * it never has to remember anything, and a changed address or cart changes the prices.
   */
  async checkout(ctx, { delivery, items, values }) {
    if (!delivery) return { steps: { delivery: { text: "Prices depend on where it goes." } } };
    const grams = items.reduce((n, i) => n + i.qty * (i.values.weight ?? 0), 0), rates = await ratesFor(ctx, delivery, grams);
    if (!rates.length) return { steps: { delivery: { error: "Acme doesn't deliver to this country." } } };
    const chosen = rates.find((r) => r.service === values.delivery?.service);
    return {
      steps: { delivery: { form: { required: ["service"], properties: {
        service: { type: "string", title: "Service", oneOf: rates.map((r) => ({ const: r.service, title: r.title, description: r.days, cents: r.cents, charge: `delivery.${r.service}` })) },
        note: { type: "string", title: "Note for the driver", maxLength: 100 },
      } } } },
      charges: chosen ? [{ kind: "delivery", option: chosen.service, label: `Delivery, ${chosen.title.toLowerCase()}`, cents: chosen.cents }] : [],
    };
  },

  /** An event can arrive more than once: each handler has to be safe to repeat. */
  events: {
    async "order.placed"(ctx, event) {
      const started = Date.now(), { createFor } = await ctx.settings.get(), order = await ctx.orders.get(event.data.orderId);
      if (createFor?.length && !createFor.includes(order.total - (order.chargesTotal ?? 0) < 50 ? "small" : "large")) return ctx.log.info(`No shipment for order ${order.id.slice(0, 8)}: its total isn't one you chose.`);
      return ctx.log.info(`Shipment ${await ship(ctx, order)} for order ${order.id.slice(0, 8)}, in ${ms(Date.now() - started)}.`);
    },
    async "order.status_changed"(ctx, event) {
      if (event.data.to !== "cancelled") return;
      const id = await cancel(ctx, event.data.orderId);
      if (id) await ctx.log.info(`Shipment ${id} cancelled.`);
    },
    async "time.hourly"(ctx) { const n = await track(ctx, await open(ctx)); if (n) await ctx.log.info(`Looked up ${n} shipments.`); },
  },

  /** What the pages in ui/ may ask for (each page only what the manifest lists for it). */
  actions: {
    async listShipments(ctx, { state }) {
      return ctx.data.collection("shipments").find(state === "open" ? { state: { $in: OPEN } } : {}, { sort: { createdAt: -1 }, limit: 100 });
    },
    async trackAll(ctx) { return track(ctx, await open(ctx)); },
    async delivery(ctx, _input, { record }) {
      const order = await ctx.orders.get(record.id), own = await ctx.fields.get("order", record.id);
      return { shipmentId: own?.shipmentId ?? null, state: own?.state ?? null, cancelled: order.status === "cancelled", grams: await gramsOf(ctx, order) };
    },
    async createShipment(ctx, _input, { record, name }) {
      const order = await ctx.orders.get(record.id);
      if (order.status === "cancelled") throw new Error("This order was cancelled.");
      const id = await ship(ctx, order);
      await ctx.log.info(`Shipment ${id} for order ${order.id.slice(0, 8)}, created by ${name}.`);
      return id;
    },
    async cancelShipment(ctx, _input, { record, name }) { const id = await cancel(ctx, record.id); if (id) await ctx.log.info(`Shipment ${id} cancelled by ${name}.`); return id; },
  },
};
