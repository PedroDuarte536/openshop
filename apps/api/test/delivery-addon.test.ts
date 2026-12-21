// OpenShop's own delivery addon (official/openshop.delivery): its rules one by one, then a shop that uses it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { sampleZips } from "../../../scripts/build-sample-addons.ts";
import { b64 } from "./addon-helpers.ts";
import { addonShop } from "./addon-shop.ts";
import { HOME, visitor } from "./shop-helpers.ts";

const lib = "../../../official/openshop.delivery/lib/";
const { parcel, postcodeFits, rowFor, waysTo, zoneOf } = await import(`${lib}prices.js`), { checkSetup, EMPTY } = await import(`${lib}setup.js`);
const SETUP = {
  ...EMPTY, sender: "Maison Dune\nLisbon", ways: [{ id: "standard", title: "Standard", days: "2 to 4 days", tracking: "https://carrier.example/t/{number}" }, { id: "express", title: "Express", days: "The next day", tracking: "" }],
  zones: [
    { id: "pt", name: "Portugal", countries: ["PT"], postcodes: [], days: {}, prices: { standard: [{ upTo: 1000, cents: 390 }, { upTo: 5000, cents: 590 }, { upTo: null, cents: 1290 }], express: [{ upTo: 5000, cents: 990 }] } },
    { id: "islands", name: "Islands", countries: ["PT"], postcodes: ["9*"], days: { standard: "7 days" }, prices: { standard: [{ upTo: null, cents: 1490 }] } },
    { id: "eu", name: "Nearby", countries: ["ES", "FR"], postcodes: [], days: {}, prices: { standard: [{ upTo: 5000, cents: 1190 }] } },
  ],
  places: [{ id: "studio", name: "Studio", address: "Rua das Flores 12, Lisbon", hours: "Mon to Fri 10–18" }],
};
const item = (weight: number | undefined, qty = 1, more: object = {}) => ({ name: "Vase", qty, values: { ...(weight === undefined ? {} : { weight }), ...more } });
const ways = (to: object, items: object[], productsCents = 2000, setup: object = SETUP) => { const r = waysTo(setup, { country: "PT", postcode: "1200-001", productsCents, items, ...to }); return r.reason ?? r.ways.map((w: { id: string; cents: number }) => `${w.id} ${w.cents}`); };

test("prices: the first row that covers the parcel, in the zone of the address", () => {
  assert.deepEqual(ways({}, [item(800)]), ["standard 390", "express 990", "pickup-studio 0"]);
  assert.deepEqual(ways({}, [item(800, 2)]), ["standard 590", "express 990", "pickup-studio 0"]);
  assert.deepEqual(ways({}, [item(1000)]), ["standard 390", "express 990", "pickup-studio 0"], "up to and including");
  assert.deepEqual(ways({}, [item(6000)]), ["standard 1290", "pickup-studio 0"], "too heavy for express");
  assert.deepEqual(ways({ postcode: "9500-321" }, [item(800)]), ["standard 1490", "pickup-studio 0"], "the islands are inside Portugal, and go first");
  assert.deepEqual(ways({ country: "ES", postcode: "28001" }, [item(800)]), ["standard 1190", "pickup-studio 0"]);
  assert.deepEqual(ways({ country: "BR" }, [item(800)]), ["pickup-studio 0"], "a country without a zone");
  const sent = { ...SETUP, places: [] };
  assert.deepEqual([ways({ country: "BR" }, [item(800)], 1, sent), ways({ country: "FR", postcode: "75001" }, [item(9000)], 1, sent), ways({}, [item(800, 1, { pickupOnly: true })], 1, sent)], ["country", "tooMuch", "pickupOnly"]);
});

test("prices: by value or pieces, surcharges, unknown weights, bundles, things that can't be sent", () => {
  const by = (basis: string) => ({ ...SETUP, basis, places: [], zones: [{ ...SETUP.zones[0], prices: { standard: [{ upTo: basis === "value" ? 5000 : 2, cents: 500 }, { upTo: null, cents: 0 }] } }] });
  assert.deepEqual([ways({}, [item(1)], 5000, by("value")), ways({}, [item(1)], 5001, by("value"))], [["standard 500"], ["standard 0"]]);
  assert.deepEqual([ways({}, [item(1, 2)], 1, by("items")), ways({}, [item(1, 2), item(1)], 1, by("items"))], [["standard 500"], ["standard 0"]]);
  assert.deepEqual(ways({}, [item(800, 2, { surcharge: 4.5 })])[0], "standard 1490", "for each piece");
  assert.equal(parcel([item(undefined, 3)], 500).grams, 1500);
  const set = { name: "Set", qty: 2, values: {}, components: [{ qty: 2, values: { weight: 300, surcharge: 1 } }, { qty: 1, values: {} }] };
  assert.deepEqual(parcel([set], 500), { grams: 2200, pieces: 2, extraCents: 400, pickupOnly: [] });
  assert.equal(parcel([{ ...set, values: { weight: 900 } }], 500).grams, 1800, "its own weight goes before what is in it");
  assert.deepEqual(parcel([{ ...set, components: [{ qty: 1, values: { pickupOnly: true } }] }], 0).pickupOnly, ["Set"]);
});

test("postcodes and zones", () => {
  for (const [p, code, yes] of [["9*", "9500-321", true], ["9*", "1900", false], ["1000-1999", "1200-001", true], ["1000-1999", "2000", false], ["IM*", "im1 2ab", true], ["SW1A 1AA", "sw1a1aa", true], ["SW1A 1AA", "sw1a1ab", false], ["9*", null, false], ["10-19", "AB1", false]] as const) assert.equal(postcodeFits(p, code), yes, `${p} ${code}`);
  const rest = { ...SETUP, zones: [{ id: "x", countries: ["*"], postcodes: [], prices: {} }, ...SETUP.zones] };
  assert.deepEqual([zoneOf(rest, "BR", "").id, zoneOf(rest, "ES", "").id, zoneOf(SETUP, "BR", "")], ["x", "eu", null]);
  assert.equal(rowFor([], 5), null);
});

test("the prices page: what is wrong is said in words", () => {
  assert.deepEqual(checkSetup(SETUP), SETUP);
  const zone = (z: object) => ({ ...SETUP, zones: [{ ...SETUP.zones[0], ...z }] }), way = (w: object) => ({ ...SETUP, ways: [{ ...SETUP.ways[0], ...w }, SETUP.ways[1]] });
  for (const [s, says] of [
    [way({ title: "" }), /name of a way to deliver is missing/], [way({ title: "express" }), /Two ways to deliver have the same name/], [way({ id: "pickup-x" }), /another name/], [way({ tracking: "http://x/{number}" }), /must start with https/], [way({ tracking: "https://x.io/" }), /\{number\}/],
    [zone({ countries: [] }), /Portugal has no countries/], [zone({ countries: ["Portugal"] }), /isn't a country code/], [zone({ prices: {} }), /Portugal has no prices/], [zone({ prices: { standard: [{ upTo: null, cents: -1 }] } }), /Portugal, Standard: a price must be 0 or more/], [zone({ prices: { standard: [{ upTo: null, cents: 1 }, { upTo: null, cents: 2 }] } }), /two rows end/],
    [{ ...SETUP, zones: [...SETUP.zones, { ...SETUP.zones[0], id: "again", name: "Again" }] }, /PT is in Portugal and in Again/], [{ ...SETUP, places: [{ id: "a", name: "A", address: "" }] }, /A: the address is missing/], [{ ...SETUP, basis: "mood" }, /what prices depend on/], [null, /what prices depend on/],
  ] as const) assert.throws(() => checkSetup(s), says);
});

test("a change that says nothing is an error, not silence", async () => {
  const c = await addonShop(), man = { storage: { collections: { things: {} } }, capabilities: { backoffice: ["screens"] }, backoffice: { folder: "ui", screens: [{ id: "s", title: "S", file: "ui/s.html", actions: ["go"] }] } };
  await c.install(`export default { actions: { async go(ctx, how) { const t = ctx.data.collection("things"); await t.insert({ id: "a", n: 1 }); const step = { op: "updateWhere", collection: "things", id: "a", where: {}, ...how }; try { await ctx.data.batch([step]); } catch (e) { return e.message; } return (await t.get("a")).n; } } };`, man, { "ui/s.html": "x" });
  const go = async (how: object) => { const r = (await c.api("POST", "/api/addon-views/acme.parcel/s/call", { action: "go", input: how })).json().value; await c.db.store.collection("addon_acme_parcel__things").delete("a"); return r; };
  assert.equal(await go({ set: { n: 2 } }), 2);
  assert.equal(await go({ change: { set: { n: 2 } } }), "updateWhere needs what to change: set, inc or both");
});

const ID = "openshop.delivery", STEP = `${ID}:delivery`;
test("a shop with it, from installing to the parcel at the customer's", async () => {
  const c = await addonShop(), zip = b64(sampleZips()["13-openshop.delivery-1.1.0.zip"]), risks = (await c.api("POST", "/api/addons/review", { zip })).json().risks.map((r: { id: string }) => r.id);
  assert.deepEqual(risks, ["data:orders.read", "data:orders.write", "storefront:blocks"]);
  assert.equal((await c.api("POST", "/api/addons", { zip, accept: risks })).json().addon?.status ?? (await c.api("GET", `/api/addons/${ID}`)).json().status, "on");
  const call = async (view: string, action: string, input: unknown = null, recordId?: string) => { const r = await c.api("POST", `/api/addon-views/${ID}/${view}/call`, { action, input, ...(recordId ? { recordId } : {}) }); return r.statusCode === 200 ? r.json().value : r.json().error; };
  const vase = await c.product({ name: "Vase", price: 40, stock: 50, addonValues: { [ID]: { weight: 800 } } }), lamp = await c.product({ name: "Lamp", price: 90, stock: 5, addonValues: { [ID]: { weight: 2000, surcharge: 3, pickupOnly: true } } });

  // Nothing is asked before there are prices.
  const early = visitor(c.app);
  await early.add(vase.id);
  assert.deepEqual((await early.details("a@b.io")).steps.map((s: { id: string }) => s.id), ["contact", "address"]);
  assert.match(await call("setup", "saveSetup", { ...SETUP, zones: [{ ...SETUP.zones[0], countries: ["XX1"] }] }), /isn't a country code/);
  assert.equal((await call("setup", "saveSetup", SETUP)).ready, true);
  assert.deepEqual((await c.api("GET", "/api/costs")).json()[0].options.map((o: { tag: string }) => o.tag), ["delivery.standard", "delivery.express", "delivery.pickup"], "offers can be for each of them at once");
  const free = await c.api("POST", "/api/discounts", { name: "Free from 75", label: "Free from €75", target: { type: "costs", tags: ["delivery.standard"] }, effect: { type: "percent", bp: 10000 }, conditions: { minSubtotalCents: 7500 } });
  assert.equal(free.statusCode, 201);

  const v = visitor(c.app), estimate = (id: string, country?: string) => v.ok("POST", `/api/shop/addons/${ID}/estimate`, { input: { productId: id, country } }).then((r) => r.value);
  assert.deepEqual((await estimate(vase.id)).ways, [{ title: "Standard", days: "2 to 4 days", cents: 390 }, { title: "Express", days: "The next day", cents: 990 }]);
  assert.deepEqual([(await estimate(vase.id, "ES")).ways[0].cents, (await estimate(vase.id, "BR")).country, (await estimate(lamp.id)).pickupOnly], [1190, "PT", true]);
  await v.add(vase.id);
  let co = await v.details("ann@b.io");
  const options = () => co.steps.find((s: { id: string }) => s.id === STEP).fields[0].options.map((o: { value: string; cents: number; nowCents?: number }) => [o.value, o.nowCents ?? o.cents]);
  assert.deepEqual(options(), [["standard", 390], ["express", 990], ["pickup-studio", 0]]);
  await v.add(vase.id);
  co = await v.checkout();
  assert.deepEqual(options(), [["standard", 0], ["express", 990], ["pickup-studio", 0]], "1.6 kg, and free from 75");
  co = await v.answer(STEP, { way: "standard", note: "Ring twice" });
  assert.deepEqual([co.payCents, co.charges[0].label, co.charges[0].listCents], [8000, "Delivery, Standard", 590]);
  co = await v.answer("address", { ...HOME, postcode: "9500-321", city: "Ponta Delgada" });
  assert.deepEqual([co.ready, options()], [true, [["standard", 0], ["pickup-studio", 0]]], "the islands: no express, and the offer holds there too");
  await v.answer("address", HOME);
  await v.add(lamp.id);
  co = await v.checkout();
  assert.deepEqual([co.ready, options(), co.steps[2].text], [false, [["pickup-studio", 0]], "Lamp can't be sent, so please choose where to pick up your order."]);
  await v.call("DELETE", `/api/shop/cart/items/${lamp.id}`);
  co = await v.answer(STEP, { way: "standard", note: "Ring twice" });
  const orderId = (await v.place(co.quote)).json().id;

  const until = async <T,>(what: string, f: () => Promise<T>): Promise<NonNullable<T>> => { for (let i = 0; i < 200; i++) { const x = await f(); if (x) return x; await new Promise((r) => setTimeout(r, 25)); } throw new Error(`never: ${what}`); };
  const s = await until("the shipment", () => call("order", "shipment", null, orderId));
  assert.deepEqual([s.state, s.title, s.grams, s.note, s.items, s.country], ["open", "Standard", 1600, "Ring twice", [{ name: "Vase", sku: null, qty: 2, contains: [] }], "PT"]);
  const track = () => v.ok("POST", `/api/shop/addons/${ID}/track`, { input: { orderId } }).then((r) => r.value);
  assert.deepEqual([(await track()).state, (await call("shipments", "shipments", { state: "open" })).counts.open], ["open", 1]);
  assert.match(await call("shipments", "send", { id: s.id, tracking: "<b>" }), /only letters/);
  assert.equal((await call("shipments", "send", { id: s.id, tracking: "CT 123" })).trackingUrl, "https://carrier.example/t/CT%20123");
  assert.deepEqual([(await c.db.orders.get(orderId))!.status, (await track()).trackingUrl], ["shipped", "https://carrier.example/t/CT%20123"]);
  const shown = (await c.api("GET", `/api/orders/${orderId}`)).json().addons[0].items;
  assert.deepEqual(shown.map((i: { title: string; value: string }) => [i.title, i.value]), [["Delivery", "Sent"], ["Tracking number", "CT 123"]]);
  assert.equal((await call("order", "send", { id: s.id, tracking: "CT 124" }, orderId)).tracking, "CT 124", "a typing mistake, corrected");
  assert.equal((await call("order", "reopen", { id: s.id }, orderId)).state, "open");
  await c.api("PATCH", `/api/orders/${orderId}`, { status: "cancelled" });
  await until("cancelled", async () => (await call("order", "shipment", null, orderId)).state === "cancelled");
  assert.match(await call("shipments", "send", { id: s.id, tracking: "" }), /is cancelled/);

  // Picked up; and an order someone marks as shipped by hand.
  const w = visitor(c.app);
  await w.add(lamp.id); await w.details("bo@b.io");
  co = await w.answer(STEP, { way: "pickup-studio" });
  assert.deepEqual(co.charges, [{ kind: "delivery", option: "pickup", label: "Pick up: Studio", cents: 0 }]);
  const picked = (await w.place(co.quote)).json().id, p = await until("to pick up", () => call("order", "shipment", null, picked));
  assert.match(await call("shipments", "send", { id: p.id, tracking: "" }), /picked up by the customer/);
  assert.equal((await call("shipments", "collected", { id: p.id })).state, "collected");
  const third = (await c.app.inject({ method: "POST", url: "/api/shop/orders", payload: { items: [{ productId: vase.id, qty: 1 }], customer: { name: "C", email: "c@b.io" }, delivery: HOME, answers: { [STEP]: { way: "express" } } } })).json();
  assert.equal(third.total, 49.9);
  await until("third", () => call("order", "shipment", null, third.id));
  await c.api("PATCH", `/api/orders/${third.id}`, { status: "shipped" });
  await until("sent by hand", async () => (await call("order", "shipment", null, third.id)).state === "sent");

  // From the list of orders: what can be sent is, the rest is said; a shipment is made for an order that had none.
  const more = async () => (await c.app.inject({ method: "POST", url: "/api/shop/orders", payload: { items: [{ productId: vase.id, qty: 1 }], customer: { name: "D", email: "d@b.io" }, delivery: HOME, answers: { [STEP]: { way: "standard" } } } })).json().id as string;
  const [one, two] = [await more(), await more()], state = async (id: string) => (await c.api("GET", `/api/orders/${id}`)).json().addonValues?.[ID]?.shipment;
  await until("both", async () => (await state(one)) && (await state(two)));
  await c.db.store.collection("addon_openshop_delivery__shipments").deleteWhere({ orderId: two });
  const todo = await call("todo", "todo");
  assert.deepEqual([todo.open, todo.pickup, todo.oldest[0].orderId, await state(one), await state(picked), await state(orderId)], [1, 0, one, "open", "collected", "cancelled"]);
  assert.deepEqual((await call("shipments", "shipments", { state: "all", orders: [one, two] })).list.map((x: { orderId: string }) => x.orderId).sort(), [one, two].sort());
  assert.equal((await c.api("POST", `/api/addon-buttons/${ID}/send-orders`, { ids: [one, two, picked, orderId] })).json().message, "2 orders are marked as sent. 2 were sent, collected or cancelled already.");
  assert.deepEqual([await state(one), (await c.db.orders.get(two))!.status], ["sent", "shipped"]);

  // Coming from a version whose orders didn't say how far they are.
  const manifest = (await c.db.addons.get(ID))!;
  await c.db.addons.update(ID, { setUp: "1.0.0", manifest: { ...manifest.manifest, version: "1.0.0" }, fingerprint: "older" });
  for (const id of [one, picked]) await c.db.orders.update(id, { [`x_openshop_delivery__shipment`]: undefined } as never);
  assert.equal(await state(one), undefined);
  assert.ok((await c.api("POST", "/api/addons", { zip, accept: risks })).statusCode < 300);
  assert.deepEqual([await state(one), await state(picked)], ["sent", "collected"]);

  // New prices count at once, and what isn't offered any more has to be chosen again.
  const x = visitor(c.app);
  await x.add(vase.id); await x.details("d@b.io");
  assert.equal((await x.answer(STEP, { way: "express" })).payCents, 4990);
  await call("setup", "saveSetup", { ...SETUP, ways: [SETUP.ways[0]], zones: [{ ...SETUP.zones[0], prices: { standard: [{ upTo: null, cents: 450 }] } }] });
  co = await x.checkout();
  assert.deepEqual([co.ready, options()], [false, [["standard", 450], ["pickup-studio", 0]]]);
});
