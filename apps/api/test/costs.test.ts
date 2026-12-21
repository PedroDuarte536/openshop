// Offers on what addons charge: from the list of costs to the order and the reports, with addons that come and go.
import { test } from "node:test";
import assert from "node:assert/strict";
import { memoryStore } from "./store.ts";
import { readChargeOptions } from "../src/costs.ts";
import { migrateOffers } from "../src/migrations.ts";
import { openDb } from "../src/types.ts";
import { addonShop } from "./addon-shop.ts";
import { signedInCustomer } from "./catalogue-helpers.ts";
import { visitor } from "./shop-helpers.ts";

const MAN = {
  openshop: "^0.2.3", capabilities: { checkout: ["steps", "charges"] }, settings: "settings.json",
  checkout: { steps: [{ id: "delivery", title: "Delivery" }], charges: [{ kind: "delivery", title: "Delivery" }] },
};
const SETTINGS = { "settings.json": JSON.stringify({ type: "object", properties: { express: { type: "boolean", title: "Express", default: true } } }) };
/** Standard 6.00 and express 12.50; which there are is a setting. */
const CODE = `const LIST = { standard: ["Standard", 600], express: ["Express", 1250] };
const offered = async (ctx) => { const { express } = await ctx.settings.get(); return Object.entries(LIST).filter(([id]) => express || id !== "express"); };
export default {
  async chargeOptions(ctx) { return { delivery: (await offered(ctx)).map(([id, [title]]) => ({ id, title })) }; },
  async checkout(ctx, c) {
    const list = await offered(ctx), chosen = LIST[c.values.delivery?.service];
    return { steps: { delivery: { form: { required: ["service"], properties: { service: { type: "string", title: "Service", oneOf: list.map(([id, [title, cents]]) => ({ const: id, title, cents, charge: "delivery." + id })) } } } } },
      charges: chosen ? [{ kind: "delivery", option: c.values.delivery.service, label: "Delivery, " + chosen[0].toLowerCase(), cents: chosen[1] }] : [] };
  },
};`;
const STEP = "acme.parcel:delivery", free = { effect: { type: "percent", bp: 10000 } };
type Shop = Awaited<ReturnType<typeof addonShop>>;
const offer = async (c: Shop, body: Record<string, unknown>) => { const r = await c.api("POST", "/api/discounts", { name: body.label ?? "Offer", label: "Offer", ...body }); assert.equal(r.statusCode, 201, r.body); return r.json(); };
const code = async (c: Shop, id: string, text: string) => assert.equal((await c.api("POST", `/api/discounts/${id}/codes`, { code: text })).statusCode, 201);
async function shopper(c: Shop, price = 40, qty = 1, session = "") { const p = await c.product({ name: "Vase", price, stock: 50 }), v = visitor(c.app, session); await v.add(p.id, qty); return { ...v, product: p }; }
const costs = async (c: Shop) => (await c.api("GET", "/api/costs")).json();

test("free standard delivery from 50, and express 5 off: shown while choosing, charged, on the order and in the reports", async () => {
  const c = await addonShop();
  await c.install(CODE, MAN, SETTINGS);
  const from50 = await offer(c, { label: "Free delivery from €50", target: { type: "costs", tags: ["delivery.standard"] }, ...free, conditions: { minSubtotalCents: 5000 } });
  const less = await offer(c, { label: "Express for less", target: { type: "costs", tags: ["delivery.express"] }, effect: { type: "amountOff", cents: 500 } });
  const v = await shopper(c);
  let cart = await v.cart();
  assert.deepEqual(cart.waiting.map((w: { label: string; missingCents?: number }) => [w.label, w.missingCents ?? null]), [["Express for less", null], ["Free delivery from €50", 1000]], "the cart says what comes, before any delivery is chosen");
  let co = await v.details("a@b.io");
  const options = () => co.steps[2].fields[0].options.map((o: { value: string; cents: number; nowCents?: number }) => [o.value, o.cents, o.nowCents ?? null]);
  assert.deepEqual(options(), [["standard", 600, null], ["express", 1250, 750]]);
  await v.add(v.product.id, 1);
  co = await v.checkout();
  assert.deepEqual(options(), [["standard", 600, 0], ["express", 1250, 750]]);
  co = await v.answer(STEP, { service: "standard" });
  assert.deepEqual([co.ready, co.payCents, co.charges], [true, 8000, [{ kind: "delivery", option: "standard", label: "Delivery, standard", cents: 0, listCents: 600, offers: [{ label: "Free delivery from €50" }] }]]);
  const id = (await v.place(co.quote)).json().id, o = (await c.db.orders.get(id))!;
  assert.deepEqual([o.total, o.subtotal, o.discountTotal, o.chargesTotal, o.chargesDiscount], [80, 80, 0, 0, 6]);
  assert.deepEqual(o.charges, [{ addonId: "acme.parcel", kind: "delivery", option: "standard", label: "Delivery, standard", amount: 0, listAmount: 6, discounts: [{ discountId: from50.id, label: "Free delivery from €50", amount: 6 }] }]);
  assert.deepEqual(o.discounts, [{ discountId: from50.id, label: "Free delivery from €50", source: "cost", amount: 6, on: "costs" }]);
  const seen = (await v.ok("GET", `/api/shop/orders/${id}`));
  assert.deepEqual([seen.discounts, seen.charges[0].listCents, seen.totalCents], [[], 600, 8000], "the customer sees it on the delivery, not as a discount on products");

  const e = await shopper(c);
  await e.details("c@d.io");
  co = await e.answer(STEP, { service: "express" });
  assert.equal(co.payCents, 4750);
  const second = (await e.place(co.quote)).json().id;
  const s = (await c.api("GET", "/api/reports/summary")).json();
  assert.deepEqual([s.revenue, s.charges, s.chargesDiscount, s.discountCost, s.chargesByKind], [120, 7.5, 11, 0, [{ kind: "delivery", title: "Delivery", orders: 2, amount: 7.5, given: 11 }]]);
  assert.deepEqual((await c.api("GET", "/api/reports/discounts?groupBy=discount")).json().items.map((x: { name: string; discountCost: number; orders: number }) => [x.name, x.orders, x.discountCost]), [["Free delivery from €50", 1, 6], ["Express for less", 1, 5]]);
  assert.deepEqual((await c.db.redemptions.find({ discountId: less.id })).map((r) => r.amountCents), [500]);
  const [row] = await costs(c);
  assert.deepEqual([row.tag, row.title, row.addedBy, row.offers, row.last30], ["delivery", "Delivery", [{ id: "acme.parcel", name: "Acme Parcel" }], [], { orders: 2, amount: 7.5, given: 11 }]);
  assert.deepEqual(row.options.map((x: { tag: string; offers: { name: string }[]; last30: object }) => [x.tag, x.offers.map((y) => y.name), x.last30]), [["delivery.standard", ["Free delivery from €50"], { orders: 1, amount: 0, given: 6 }], ["delivery.express", ["Express for less"], { orders: 1, amount: 7.5, given: 5 }]]);
  // Cancelling gives the use back, like for any offer.
  await c.api("PATCH", `/api/orders/${second}`, { status: "cancelled" });
  assert.equal((await c.db.discounts.get(less.id))!.usedCount, 0);
});

test("offers stay and rest when the addon goes, and work again with the next one that delivers", async () => {
  const c = await addonShop();
  await c.install(CODE, MAN, SETTINGS);
  const ship = await offer(c, { label: "Free delivery", trigger: "code", target: { type: "costs", tags: ["delivery"] }, ...free }), express = await offer(c, { label: "Express", target: { type: "costs", tags: ["delivery.express"] }, ...free });
  await code(c, ship.id, "FREESHIP");
  const resting = async () => Object.fromEntries((await c.api("GET", "/api/discounts")).json().map((d: { label: string; resting: boolean }) => [d.label, d.resting]));
  assert.deepEqual(await resting(), { "Free delivery": false, Express: false });
  assert.deepEqual((await c.api("GET", "/api/addons/acme.parcel")).json().offers, [{ id: ship.id, name: "Free delivery", active: true }, { id: express.id, name: "Express", active: true }], "removing it says which offers will rest");

  // One option less, by a setting of the addon: only the offer on that one rests.
  const put = await c.api("PUT", "/api/addons/acme.parcel/settings", { values: { express: false }, version: (await c.api("GET", "/api/addons/acme.parcel/settings")).json().version });
  assert.equal(put.statusCode, 200, put.body);
  assert.deepEqual(await resting(), { "Free delivery": false, Express: true });

  const v = await shopper(c);
  let cart = await v.ok("POST", "/api/shop/cart/codes", { code: "FREESHIP" });
  assert.deepEqual(cart.rejectedCodes, [{ code: "FREESHIP", reason: "cost_later", for: "delivery" }]);
  await c.api("DELETE", "/api/addons/acme.parcel");
  assert.deepEqual(await resting(), { "Free delivery": true, Express: true });
  cart = await v.cart();
  assert.deepEqual([cart.rejectedCodes, cart.codes], [[{ code: "FREESHIP", reason: "no_cost", for: "delivery" }], ["FREESHIP"]]);
  assert.equal((await costs(c)).find((x: { tag: string }) => x.tag === "delivery").addedBy.length, 0, "the cost stays in the list while an offer names it");

  // Another carrier calls it shipping. Joined, it is the same to offers and reports.
  await c.install(CODE.replaceAll("delivery: (await", "shipping: (await").replace('kind: "delivery"', 'kind: "shipping"').replace('"delivery." + id', '"shipping." + id'), { ...MAN, id: "other.carrier", name: "Other", checkout: { ...MAN.checkout, charges: [{ kind: "shipping", title: "Shipping" }] } }, SETTINGS);
  assert.deepEqual(await resting(), { "Free delivery": true, Express: true });
  let r = await c.api("PUT", "/api/costs/shipping", { joinedTo: "delivery" });
  assert.equal(r.json().find((x: { tag: string }) => x.tag === "shipping").joinedTo, "delivery");
  assert.deepEqual(await resting(), { "Free delivery": false, Express: false });
  await v.details("a@b.io");
  let co = await v.answer("other.carrier:delivery", { service: "standard" });
  assert.deepEqual([co.payCents, co.charges[0].cents, co.charges[0].offers], [4000, 0, [{ label: "Free delivery", code: "FREESHIP" }]]);
  assert.equal((await v.place(co.quote)).statusCode, 201);
  assert.deepEqual((await c.api("GET", "/api/reports/summary")).json().chargesByKind, [{ kind: "delivery", title: "Delivery", orders: 1, amount: 0, given: 6 }]);
  for (const [tag, to, status] of [["delivery", "shipping", 409], ["shipping", "shipping", 400], ["shipping", "nothing", 400], ["nothing", "delivery", 404]] as const) { r = await c.api("PUT", `/api/costs/${tag}`, { joinedTo: to }); assert.equal(r.statusCode, status, `${tag} -> ${to}: ${r.body}`); }
});

test("which offers win can depend on the delivery, and the order costs what was shown", async () => {
  const c = await addonShop();
  await c.install(CODE, MAN, SETTINGS);
  const g = (await c.api("POST", "/api/offer-groups", { name: "Sale or free delivery" })).json().id;
  await offer(c, { label: "Sale", effect: { type: "percent", bp: 1000 }, groupIds: [g] });
  await offer(c, { label: "Free delivery", target: { type: "costs", tags: ["delivery"] }, ...free, groupIds: [g] });
  const v = await shopper(c);
  assert.deepEqual([(await v.cart()).totalCents, (await v.cart()).scenarios], [3600, []], "before there is a delivery, only the sale does something");
  await v.details("a@b.io");
  let co = await v.answer(STEP, { service: "standard" });
  assert.deepEqual([co.payCents, co.scenarios.map((s: { title: string; totalCents: number; selected: boolean }) => [s.title, s.totalCents, s.selected])], [4000, [["Free delivery", 4000, true], ["Sale", 4200, false]]]);
  await v.ok("PUT", "/api/shop/cart/selection", { scenario: co.scenarios[1].key });
  co = await v.checkout();
  assert.deepEqual([co.payCents, co.totalCents], [4200, 3600]);
  const r = await v.place(co.quote), o = (await c.db.orders.get(r.json().id))!;
  assert.deepEqual([r.statusCode, o.total, o.discounts!.map((d) => d.label)], [201, 42, ["Sale"]]);
  // The offer ends between the last look and the order: nothing is charged that wasn't shown.
  const w = await shopper(c);
  await w.details("b@b.io");
  co = await w.answer(STEP, { service: "standard" });
  for (const d of (await c.api("GET", "/api/discounts")).json()) await c.api("POST", `/api/discounts/${d.id}/pause`);
  const late = await w.place(co.quote);
  assert.deepEqual([late.statusCode, late.json().code, late.json().checkout.payCents], [409, "prices_changed", 4600]);
});

test("several codes in one cart: up to five, each for its own part", async () => {
  const c = await addonShop();
  await c.install(CODE, MAN, SETTINGS);
  const ship = await offer(c, { label: "Free delivery", trigger: "code", target: { type: "costs", tags: ["delivery"] }, ...free }), ten = await offer(c, { label: "Ten", trigger: "code", scope: "order", effect: { type: "percent", bp: 1000 } });
  await code(c, ship.id, "FREESHIP"); await code(c, ten.id, "TENOFF");
  for (let i = 0; i < 4; i++) await code(c, ten.id, `MORE${i}`);
  const v = await shopper(c), add = (text: string) => v.call("POST", "/api/shop/cart/codes", { code: text });
  for (const x of ["TENOFF", "freeship", "MORE0", "MORE1", "MORE2"]) assert.equal((await add(x)).statusCode, 200);
  assert.equal((await add("MORE3")).statusCode, 409);
  assert.equal((await add("TENOFF")).statusCode, 200, "again the same one is fine");
  await v.details("a@b.io");
  const co = await v.answer(STEP, { service: "express" });
  assert.deepEqual([co.payCents, co.rejectedCodes.map((x: { code: string; reason: string }) => [x.code, x.reason])], [3600, [["MORE0", "same_offer"], ["MORE1", "same_offer"], ["MORE2", "same_offer"]]]);
  const o = (await c.db.orders.get((await v.place(co.quote)).json().id))!;
  assert.deepEqual(o.discounts!.map((d) => d.code).sort(), ["FREESHIP", "MORE0"].sort().map((x) => (x === "MORE0" ? "TENOFF" : x)));
  // From another system, in one request.
  const api = await c.app.inject({ method: "POST", url: "/api/shop/orders", payload: { items: [{ productId: v.product.id, qty: 1 }], customer: { name: "B", email: "b@b.io" }, delivery: { line1: "1", postcode: "1200-001", city: "Lisbon", country: "PT" }, answers: { [STEP]: { service: "express" } }, codes: ["FREESHIP", "TENOFF"] } });
  assert.deepEqual([api.statusCode, api.json().total], [201, 36]);
});

test("trade customers never get free delivery", async () => {
  const c = await addonShop();
  await c.install(CODE, MAN, SETTINGS);
  const { customer, cookie } = await signedInCustomer(c, "trade@b.io"), profile = (await c.api("POST", "/api/discount-profiles", { name: "Trade", publicLabel: "Trade" })).json();
  await c.api("POST", `/api/discount-profiles/${profile.id}/members`, { add: [{ customerId: customer.id }] });
  assert.equal((await c.api("POST", "/api/discounts", { name: "x", label: "x", ...free, audience: { type: "everyone", exceptProfileIds: ["nobody"] } })).statusCode, 400);
  const d = await offer(c, { label: "Free delivery", target: { type: "costs", tags: ["delivery"] }, ...free, audience: { type: "everyone", exceptProfileIds: [profile.id] }, trigger: "code" });
  await code(c, d.id, "FREESHIP");
  const pay = async (session: string) => { const v = await shopper(c, 40, 1, session), r = await v.call("POST", "/api/shop/cart/codes", { code: "FREESHIP" }); await v.details(session ? undefined : "a@b.io"); return [r.statusCode, (await v.answer(STEP, { service: "standard" })).payCents]; };
  assert.deepEqual([await pay(cookie), await pay("")], [[400, 4600], [200, 4000]]);
});

test("groups: a name and a list, changed together or not at all", async () => {
  const c = await addonShop(), a = await offer(c, { label: "A", ...free }), b = await offer(c, { label: "B", ...free });
  let r = await c.api("POST", "/api/offer-groups", { name: " One thank-you per order ", discountIds: [a.id, b.id] });
  const g = () => r.json().items[0];
  assert.deepEqual([r.statusCode, g().name, g().offers.map((o: { name: string }) => o.name), r.json().combinations], [201, "One thank-you per order", ["A", "B"], { worst: 2, most: 256 }]);
  const old = g();
  r = await c.api("PUT", `/api/offer-groups/${old.id}`, { name: "Thanks", discountIds: [b.id], version: old.version });
  assert.deepEqual([g().name, g().offers.map((o: { name: string }) => o.name), (await c.db.discounts.get(a.id))!.groupIds, (await c.db.discounts.get(a.id))!.version], ["Thanks", ["B"], [], 3]);
  assert.equal((await c.api("PUT", `/api/offer-groups/${old.id}`, { name: "Late", discountIds: [], version: old.version })).statusCode, 409);
  assert.equal((await c.api("PUT", `/api/offer-groups/${old.id}`, { name: "x", discountIds: ["gone"], version: 2 })).statusCode, 400);
  assert.equal((await c.api("PATCH", `/api/discounts/${a.id}`, { version: 3, groupIds: ["gone"] })).statusCode, 400);
  assert.equal((await c.api("PATCH", `/api/discounts/${a.id}`, { version: 3, groupIds: [old.id] })).statusCode, 200, "an offer can join from its own page");
  r = await c.api("DELETE", `/api/offer-groups/${old.id}`);
  assert.deepEqual([r.json().items, (await c.db.discounts.find({})).map((d) => d.groupIds)], [[], [[], []]]);
  assert.deepEqual((await c.api("GET", `/api/audit?entity=offer-group&id=${old.id}`)).json().items.map((e: { action: string }) => e.action), ["delete", "update", "create"]);
});

test("the simulator knows costs, and says which rule stopped an offer", async () => {
  const c = await addonShop();
  await c.install(CODE, MAN, SETTINGS);
  const g = (await c.api("POST", "/api/offer-groups", { name: "Sale or free delivery" })).json().id, sale = await offer(c, { label: "Sale", effect: { type: "percent", bp: 1000 }, groupIds: [g] }), ship = await offer(c, { label: "Free delivery", target: { type: "costs", tags: ["delivery"] }, ...free, groupIds: [g] }), p = await c.product({ name: "Vase", price: 40 });
  const r = (await c.api("POST", "/api/discounts/simulate", { items: [{ productId: p.id, qty: 1 }], costs: [{ tag: "delivery.express", cents: 1250 }] })).json();
  assert.deepEqual([r.result.payCents, r.result.costs[0].label, r.result.costs[0].cents, r.groups[g]], [4000, "Delivery, express", 0, "Sale or free delivery"]);
  assert.deepEqual(r.result.diagnostics.find((d: { discountId: string }) => d.discountId === sale.id), { discountId: sale.id, name: "Sale", reason: "other_scenario", stoppedBy: { discountId: ship.id, name: "Free delivery", groupId: g } });
  assert.equal((await c.api("POST", "/api/discounts/simulate", { items: [{ productId: p.id, qty: 1 }], costs: [{ tag: "Delivery!", cents: 1 }] })).statusCode, 400);
});

test("what an addon says its charges can be is checked", () => {
  const m = { checkout: { charges: [{ kind: "delivery", title: "Delivery" }] } } as never;
  assert.deepEqual(readChargeOptions(m, { delivery: [{ id: "express", title: " Express " }] }), { delivery: [{ id: "express", title: "Express" }] });
  for (const bad of [[], { wrapping: [] }, { delivery: "x" }, { delivery: [{ id: "Express", title: "x" }] }, { delivery: [{ id: "a", title: "" }] }, { delivery: [{ id: "a", title: "x" }, { id: "a", title: "y" }] }]) assert.throws(() => readChargeOptions(m, bad), /chargeOptions\(\) answered something that isn't possible/);
});

test("upgrade: offers from before keep working exactly as they did", async () => {
  const db = openDb(memoryStore()), old = (id: string, trigger: string, combinable: boolean) => db.discounts.insert({ id, trigger, combinable, target: { type: "all" } } as never);
  await old("auto", "automatic", false); await old("alone", "code", false); await old("onTop", "code", true);
  await migrateOffers(db); await migrateOffers(db);
  const t = Object.fromEntries((await db.discounts.find({})).map((d) => [d.id, d.together]));
  assert.deepEqual(t, { auto: { products: true, productCodes: true, costs: true, costCodes: true }, alone: { products: false, productCodes: false, costs: true, costCodes: true }, onTop: { products: true, productCodes: false, costs: true, costCodes: true } });
  assert.ok((await db.discounts.find({})).every((d) => !("combinable" in d) && d.groupIds.length === 0));
});
