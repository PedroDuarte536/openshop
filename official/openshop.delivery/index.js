// Delivery with the shop's own prices: asks in the checkout, keeps a list of what has to be sent, and tells customers
// where their order is. The prices themselves are worked out in lib/prices.js.
import { waysTo } from "./lib/prices.js";
import { checkSetup, EMPTY, isReady } from "./lib/setup.js";

const KEY = "setup";
const setupOf = async (ctx) => { const d = await ctx.data.collection("setup").get(KEY); return d ? { ...EMPTY, ...d.value } : null; };
const shipments = (ctx) => ctx.data.collection("shipments");
const number = (orderId) => orderId.slice(0, 8);
const REASON = { country: "We don't deliver to this country.", tooMuch: "This is more than we can send there. Please contact us.", pickupOnly: "Something in your cart can't be sent." };

/** What has to be sent for an order, and how. Works for every order, also from before this addon was there. */
async function describe(ctx, order, setup) {
  const chosen = order.answers?.find((a) => a.step === "delivery")?.values ?? {}, place = setup?.places.find((p) => `pickup-${p.id}` === chosen.way) ?? null, way = setup?.ways.find((w) => w.id === chosen.way) ?? null;
  const values = new Map();
  const of = async (id) => { if (!values.has(id)) values.set(id, (await ctx.fields.get("product", id)) ?? {}); return values.get(id); };
  let grams = 0; const items = [];
  for (const l of order.lines) {
    const parts = l.bundle?.components ?? [], own = (await of(l.productId)).weight;
    let each = own ?? (parts.length ? 0 : setup?.unknownGrams ?? 0);
    if (own === undefined) for (const c of parts) each += c.qty * ((await of(c.productId)).weight ?? setup?.unknownGrams ?? 0);
    grams += each * l.qty;
    items.push({ name: l.name, sku: l.sku ?? null, qty: l.qty, contains: parts.map((c) => ({ name: c.name, sku: c.sku ?? null, qty: c.qty * l.qty })) });
  }
  return {
    orderId: order.id, number: number(order.id), name: order.customer.name, phone: order.customer.phone ?? null, address: order.customer.address, country: order.delivery?.country ?? null, postcode: order.delivery?.postcode ?? null, city: order.delivery?.city ?? null,
    way: chosen.way ?? null, title: place ? `Pick up: ${place.name}` : way?.title ?? (chosen.way ? String(chosen.way) : "Not chosen"), pickup: !!place, note: chosen.note ?? null, grams, items, tracking: null, trackingUrl: null, sentAt: null, createdAt: order.createdAt,
  };
}
/** What staff see on the order, and in the list of orders. */
const shown = (s) => ({ shipment: s.state === "open" && s.pickup ? "pickup" : s.state, tracking: s.tracking ?? null });
async function create(ctx, order) {
  const [have] = await shipments(ctx).find({ orderId: order.id }, { limit: 1 });
  if (have) return have;
  const d = await describe(ctx, order, await setupOf(ctx)), doc = { id: crypto.randomUUID(), ...d, state: order.status === "cancelled" ? "cancelled" : order.status === "shipped" ? (d.pickup ? "collected" : "sent") : "open" };
  await ctx.data.batch([{ op: "insert", collection: "shipments", doc }, { op: "setFields", record: "order", id: order.id, values: shown(doc) }]);
  return doc;
}
/** Changes a shipment, if it is still in one of these states, and what is shown on the order with it. */
async function change(ctx, id, from, patch) {
  const s = await shipments(ctx).get(id);
  if (!s) throw new Error("This shipment isn't there any more.");
  if (!from.includes(s.state)) throw new Error(`Order ${s.number} is ${{ open: "still open", sent: "sent already", collected: "collected already", cancelled: "cancelled" }[s.state]}.`);
  await ctx.data.batch([{ op: "updateWhere", collection: "shipments", id, where: { state: s.state }, set: patch }, { op: "setFields", record: "order", id: s.orderId, values: shown({ ...s, ...patch }) }]);
  return shipments(ctx).get(id);
}
const orderIs = async (ctx, orderId, status) => { const o = await ctx.orders.get(orderId); if (o && o.status !== status && o.status !== "cancelled") await ctx.orders.setStatus(orderId, status); };

/** Sent, with or without a tracking number. Again: with another number. */
async function sendOne(ctx, { id, tracking }, { name, record }) {
  const number = typeof tracking === "string" ? tracking.trim().slice(0, 80) : "", setup = await setupOf(ctx), s = await shipments(ctx).get(id);
  if (!s || (record && s.orderId !== record.id)) throw new Error("This shipment isn't there any more.");
  if (s.pickup) throw new Error(`Order ${s.number} is picked up by the customer.`);
  if (/[^\w .\/-]/.test(number)) throw new Error("A tracking number has only letters, digits, spaces, dots and dashes.");
  const template = setup?.ways.find((w) => w.id === s.way)?.tracking, url = number && template ? template.replaceAll("{number}", encodeURIComponent(number)) : null;
  const after = await change(ctx, id, ["open", "sent"], { state: "sent", tracking: number || null, trackingUrl: url, sentAt: s.sentAt ?? new Date().toISOString() });
  if (setup?.markShipped !== false && s.state === "open") await orderIs(ctx, s.orderId, "shipped");
  if (s.state === "open") await ctx.log.info(`Order ${s.number} was sent by ${name}${number ? `, tracking number ${number}` : ""}.`);
  return after;
}

export default {
  async onInstall(ctx, { keptData }) { await ctx.log.info(keptData ? "Welcome back: your prices and shipments are still here." : "Enter your prices under “Delivery prices”. Until then, customers aren't asked about delivery."); },

  /** Before 1.1 orders didn't say how far their delivery is. */
  async onUpgrade(ctx) {
    for (let after = "", n = 0; ; ) {
      const page = await shipments(ctx).find({ id: { $gt: after } }, { sort: { id: 1 }, limit: 100 });
      for (const s of page) await ctx.fields.set("order", s.orderId, shown(s));
      n += page.length;
      if (page.length < 100) { if (n) await ctx.log.info(`The list of orders shows the delivery of ${n} ${n === 1 ? "order" : "orders"} now.`); return; }
      after = page.at(-1).id;
    }
  },

  /** What can be chosen depends on the prices page, so offers can be for one of these. */
  async chargeOptions(ctx) {
    const s = await setupOf(ctx);
    return { delivery: [...(s?.ways ?? []).map((w) => ({ id: w.id, title: w.title })), ...(s?.places.length ? [{ id: "pickup", title: "Pick up" }] : [])] };
  },

  async checkout(ctx, { delivery, items, productsCents, values }) {
    const setup = await setupOf(ctx);
    if (!isReady(setup)) return { steps: { delivery: { skip: true } } };
    if (!delivery) return { steps: { delivery: { text: "What it costs depends on where it goes." } } };
    const { ways, pickupOnly, reason } = waysTo(setup, { country: delivery.country, postcode: delivery.postcode, items, productsCents });
    if (reason) return { steps: { delivery: { error: REASON[reason] } } };
    const chosen = ways.find((w) => w.id === values.delivery?.way), option = (w) => (w.place ? "pickup" : w.id), sent = ways.some((w) => !w.place);
    return {
      steps: { delivery: {
        text: pickupOnly.length ? `${pickupOnly.join(", ")} can't be sent, so please choose where to pick up your order.` : null,
        form: { required: ["way"], properties: {
          way: { type: "string", title: "How would you like to get it?", oneOf: ways.map((w) => ({ const: w.id, title: w.title, ...(w.days ? { description: w.days } : {}), cents: w.cents, charge: `delivery.${option(w)}` })) },
          ...(setup.note && sent ? { note: { type: "string", title: "Note for the driver", maxLength: 150 } } : {}),
        } },
      } },
      charges: chosen ? [{ kind: "delivery", option: option(chosen), label: chosen.place ? chosen.title : `Delivery, ${chosen.title}`, cents: chosen.cents }] : [],
    };
  },

  events: {
    async "order.placed"(ctx, event) { const order = await ctx.orders.get(event.data.orderId); if (order) await create(ctx, order); },
    async "order.status_changed"(ctx, event) {
      const [s] = await shipments(ctx).find({ orderId: event.data.orderId }, { limit: 1 });
      if (!s) return;
      if (event.data.to === "cancelled" && s.state !== "cancelled") await change(ctx, s.id, [s.state], { state: "cancelled" });
      // Someone set the order to "Shipped" by hand.
      if (event.data.to === "shipped" && s.state === "open") await change(ctx, s.id, ["open"], { state: s.pickup ? "collected" : "sent", sentAt: event.at ?? new Date().toISOString() });
      if (event.data.from === "cancelled" && event.data.to !== "cancelled" && s.state === "cancelled") await change(ctx, s.id, ["cancelled"], { state: "open", sentAt: null });
    },
  },

  actions: {
    // ---- prices
    async setup(ctx) { const s = await setupOf(ctx); return { setup: s ?? EMPTY, ready: isReady(s) }; },
    async saveSetup(ctx, raw) {
      const value = checkSetup(raw), had = await ctx.data.collection("setup").get(KEY);
      if (had) await ctx.data.collection("setup").update(KEY, { value }); else await ctx.data.collection("setup").insert({ id: KEY, value });
      await ctx.checkout.changed();
      return { setup: value, ready: isReady(value) };
    },
    /** What a customer would be offered with what is on the page now, saved or not. */
    async tryOut(_ctx, { setup, country, postcode, grams, pieces, cents }) {
      const s = checkSetup(setup), n = Math.max(1, Math.min(999, Math.round(pieces) || 1));
      return waysTo(s, { country, postcode, productsCents: Math.round(cents) || 0, items: [{ qty: n, name: "Test", values: { weight: (Number(grams) || 0) / n } }] });
    },

    // ---- shipments
    /** `orders`: only these, as someone selected them. Those from before this addon get their shipment now. */
    async shipments(ctx, { state, orders }) {
      const all = shipments(ctx), setup = await setupOf(ctx);
      for (const id of orders ?? []) if (!(await all.count({ orderId: id }))) { const o = await ctx.orders.get(id); if (o) await create(ctx, o); }
      const list = await all.find(orders ? { orderId: { $in: orders } } : state === "all" ? {} : { state }, { sort: { createdAt: state === "open" ? 1 : -1 }, limit: 500 });
      return { list, counts: Object.fromEntries(await Promise.all(["open", "sent", "collected", "cancelled"].map(async (s) => [s, await all.count({ state: s })]))), sender: setup?.sender ?? "", ready: isReady(setup), ways: (setup?.ways ?? []).map((w) => ({ id: w.id, title: w.title, tracking: !!w.tracking })) };
    },
    send: sendOne,
    /** The button in the list of orders: everything that can be sent, without tracking numbers. */
    async sendOrders(ctx, { ids }, who) {
      let sent = 0; const not = { pickup: 0, other: 0 };
      for (const id of ids) {
        const o = await ctx.orders.get(id), s = o && (await create(ctx, o));
        if (s?.state === "open" && !s.pickup) { await sendOne(ctx, { id: s.id }, { name: who.name }); sent++; } else if (s?.state === "open") not.pickup++; else not.other++;
      }
      const n = (x, one, many) => `${x} ${x === 1 ? one : many}`;
      return [sent ? `${n(sent, "order is", "orders are")} marked as sent.` : "Nothing was changed.", ...(not.pickup ? [`${n(not.pickup, "is", "are")} picked up by the customer.`] : []), ...(not.other ? [`${n(not.other, "was", "were")} sent, collected or cancelled already.`] : [])].join(" ");
    },
    /** For the start page. */
    async todo(ctx) {
      const all = shipments(ctx), list = await all.find({ state: "open" }, { sort: { createdAt: 1 }, limit: 5 });
      return { open: await all.count({ state: "open", pickup: false }), pickup: await all.count({ state: "open", pickup: true }), oldest: list.map(({ orderId, number, name, title, createdAt }) => ({ orderId, number, name, title, createdAt })) };
    },
    async collected(ctx, { id }, { name, record }) {
      const s = await shipments(ctx).get(id);
      if (!s?.pickup || (record && s.orderId !== record.id)) throw new Error("This order is sent, not picked up.");
      const after = await change(ctx, id, ["open"], { state: "collected", sentAt: new Date().toISOString() });
      if ((await setupOf(ctx))?.markShipped !== false) await orderIs(ctx, s.orderId, "shipped");
      await ctx.log.info(`Order ${s.number} was handed over by ${name}.`);
      return after;
    },
    async reopen(ctx, { id }, { record }) {
      const s = await shipments(ctx).get(id);
      if (!s || (record && s.orderId !== record.id)) throw new Error("This shipment isn't there any more.");
      return change(ctx, id, ["sent", "collected"], { state: "open", tracking: null, trackingUrl: null, sentAt: null });
    },
    async shipment(ctx, _input, { record }) { const [s] = await shipments(ctx).find({ orderId: record.id }, { limit: 1 }); return s ?? null; },
    async createShipment(ctx, _input, { record }) { return create(ctx, await ctx.orders.get(record.id)); },
  },

  shopActions: {
    /** What sending one product costs, for its page. */
    async estimate(ctx, input) {
      const setup = await setupOf(ctx);
      if (!isReady(setup) || typeof input?.productId !== "string") return null;
      const p = await ctx.products.get(input.productId);
      if (!p?.active) return null;
      const countries = [...new Set(setup.zones.filter((z) => !z.postcodes.length).flatMap((z) => z.countries))], country = countries.includes(input.country) || (/^[A-Z]{2}$/.test(input.country ?? "") && countries.includes("*")) ? input.country : countries.find((c) => c !== "*") ?? null;
      const values = (await ctx.fields.get("product", p.id)) ?? {}, components = [];
      for (const c of p.bundle?.components ?? []) components.push({ qty: c.qty, values: (await ctx.fields.get("product", c.productId)) ?? {} });
      const { ways, pickupOnly } = waysTo(setup, { country, postcode: null, productsCents: Math.round(p.price * 100), items: [{ name: p.name, qty: 1, values, components }] });
      return { country, countries: countries.filter((c) => c !== "*"), ways: ways.filter((w) => !w.place).map(({ title, days, cents }) => ({ title, days, cents })), places: setup.places.map((x) => ({ name: x.name, address: x.address, hours: x.hours })), pickupOnly: pickupOnly.length > 0 };
    },
    /** Whoever has the address of an order may see this: its id can't be guessed. */
    async track(ctx, input) {
      if (typeof input?.orderId !== "string" || input.orderId.length < 20) return null;
      const [s] = await shipments(ctx).find({ orderId: input.orderId }, { limit: 1 });
      if (!s) return null;
      const place = s.pickup ? (await setupOf(ctx))?.places.find((p) => `pickup-${p.id}` === s.way) : null;
      return { state: s.state, title: s.title, pickup: s.pickup, sentAt: s.sentAt, tracking: s.tracking, trackingUrl: s.trackingUrl, place: place ? { address: place.address, hours: place.hours } : null };
    },
  },
};
