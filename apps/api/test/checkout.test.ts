// The checkout with real addons: each test installs one through the API and lets it run in its own process.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readAnswer } from "../src/checkout/addons.ts";
import { addonShop as setup } from "./addon-shop.ts";
import { HOME, visitor, type Visitor } from "./shop-helpers.ts";

const DELIVERY = {
  capabilities: { data: ["carts.read"], checkout: ["steps", "charges"] },
  checkout: { steps: [{ id: "delivery", title: "Delivery" }], charges: [{ kind: "delivery", title: "Delivery" }] },
  storage: { fields: { product: { weight: { type: "integer", title: "Weight (g)", editable: true } } } },
};
/** Prices by country and weight; nothing beyond the sea; express only within the country. */
const DELIVERY_CODE = `export default { async checkout(ctx, c) {
  await ctx.log.info("asked " + JSON.stringify(c));
  if (!c.delivery) return { steps: { delivery: { text: "Depends on the address." } } };
  if (c.delivery.country === "US") return { steps: { delivery: { error: "We don't deliver there." } } };
  const grams = c.items.reduce((n, i) => n + (i.values.weight ?? 0) * i.qty, 0), abroad = c.delivery.country !== "PT";
  const price = { standard: 400 + (abroad ? 500 : 0) + Math.ceil(grams / 1000) * 100, express: 990 };
  const options = [{ const: "standard", title: "Standard", description: "2 to 4 days", cents: price.standard }, ...(abroad ? [] : [{ const: "express", title: "Express", cents: price.express }])];
  const chosen = price[c.values.delivery?.service];
  return {
    steps: { delivery: { form: { required: ["service"], properties: { service: { type: "string", title: "Service", oneOf: options }, note: { type: "string", title: "For the driver" } } } } },
    charges: chosen === undefined || (abroad && c.values.delivery.service === "express") ? [] : [{ kind: "delivery", label: "Delivery, " + c.values.delivery.service, cents: chosen }],
  };
} };`;
const stepOf = (co: { steps: { id: string }[] }, id: string): any => co.steps.find((s) => s.id === id);
const STEP = "acme.parcel:delivery";
async function withCart(c: Awaited<ReturnType<typeof setup>>, price = 20, extra: object = {}): Promise<Visitor & { product: { id: string } }> {
  const product = await c.product({ name: "Vase", price, stock: 50, ...extra }), v = visitor(c.app);
  await v.add(product.id, 1);
  return { ...v, product };
}

test("an addon adds a step and a charge; both follow the address, the cart and the answers", async () => {
  const c = await setup();
  await c.install(DELIVERY_CODE, DELIVERY);
  const v = await withCart(c, 20, { addonValues: { "acme.parcel": { weight: 1500 } } });
  assert.equal((await v.cart()).costsLater, true);

  let co = await v.checkout();
  assert.deepEqual(co.steps.map((s: { id: string; title: string; done: boolean }) => [s.id, s.title, s.done]), [["contact", "Your details", false], ["address", "Delivery address", false], [STEP, "Delivery", true]]);
  assert.equal(stepOf(co, STEP).text, "Depends on the address.", "a step that asks nothing has nothing to wait for");
  assert.deepEqual([co.ready, co.charges, co.payCents], [false, [], 2000]);

  co = await v.details("ann@x.io");
  assert.deepEqual([co.ready, stepOf(co, STEP).done], [false, false]);
  assert.deepEqual(stepOf(co, STEP).fields[0].options, [{ value: "standard", label: "Standard", help: "2 to 4 days", cents: 600 }, { value: "express", label: "Express", cents: 990 }]);
  const early = await v.place(co.quote);
  assert.deepEqual([early.statusCode, early.json().code, early.json().error], [409, "checkout_incomplete", "Please complete: Delivery."]);
  const wrong = await v.call("PUT", `/api/shop/checkout/steps/${STEP}`, { values: { service: "pigeon" } });
  assert.deepEqual([wrong.statusCode, wrong.json().fields], [422, [{ field: "service", message: "must be one of the choices" }]]);

  co = await v.answer(STEP, { service: "express", note: "Ring twice" });
  assert.deepEqual([co.ready, co.charges, co.totalCents, co.payCents], [true, [{ kind: "delivery", label: "Delivery, express", cents: 990 }], 2000, 2990]);
  assert.deepEqual(stepOf(co, STEP).summary, [{ label: "Service", value: "Express" }, { label: "For the driver", value: "Ring twice" }]);
  const before = co.quote;

  // The address changes: express isn't possible there, so that has to be chosen again.
  co = await v.answer("address", { ...HOME, country: "FR", postcode: "75001", city: "Paris" });
  assert.deepEqual([co.ready, stepOf(co, STEP).done, co.charges], [false, false, []]);
  assert.match(stepOf(co, STEP).error, /check this again/);
  co = await v.answer(STEP, { service: "standard" });
  assert.equal(co.payCents, 2000 + 1100);
  // The cart changes: two weigh 3 kg.
  await v.add(v.product.id, 1);
  co = await v.checkout();
  assert.deepEqual([co.ready, co.payCents], [true, 4000 + 1200]);
  assert.equal((await v.place(before)).json().code, "prices_changed", "nobody pays an amount they weren't shown");
  // Not there at all.
  co = await v.answer("address", { ...HOME, country: "US", postcode: "10001", city: "New York" });
  assert.deepEqual([co.ready, stepOf(co, STEP).error], [false, "We don't deliver there."]);
  assert.equal((await v.place(co.quote)).json().error, "We don't deliver there.");

  co = await v.answer("address", HOME);
  const placed = await v.place(co.quote);
  assert.equal(placed.statusCode, 201, placed.body);
  const o = (await c.api("GET", `/api/orders/${placed.json().id}`)).json();
  assert.deepEqual([o.subtotal, o.total, o.chargesTotal, o.charges], [40, 47, 7, [{ addonId: "acme.parcel", kind: "delivery", label: "Delivery, standard", amount: 7 }]]);
  assert.deepEqual(o.answers, [{ addonId: "acme.parcel", step: "delivery", title: "Delivery", values: { service: "standard" }, items: [{ label: "Service", value: "Standard" }] }]);
  assert.deepEqual([o.delivery, o.customer.address], [HOME, "1 Road\n1200-001 Lisbon\nPortugal"]);
  const seen = await v.ok("GET", `/api/shop/orders/${o.id}`);
  assert.deepEqual([seen.charges, seen.totalCents, seen.answers.map((a: { title: string }) => a.title)], [[{ kind: "delivery", label: "Delivery, standard", cents: 700 }], 4700, ["Delivery address", "Delivery"]]);
});

test("what an addon is told: the cart and the place with carts.read, the person only with customers.read", async () => {
  const c = await setup();
  const code = `export default { async checkout(ctx, c) { await ctx.log.info(JSON.stringify(c)); } };`, last = async () => JSON.parse((await c.log())[0]);
  const man = (data: string[], version: string) => ({ version, capabilities: { data, checkout: ["steps"] }, checkout: { steps: [{ id: "gift", title: "Gift" }] } });
  const v = await withCart(c);
  await c.install(code, man([], "1.0.0"));
  await v.details("ann@x.io");
  assert.deepEqual(await last(), { currency: "EUR", signedIn: false, placing: false, values: {} });
  await c.install(code, man(["carts.read"], "1.0.1"));
  await v.checkout();
  const cart = await last();
  assert.deepEqual([cart.items[0].name, cart.items[0].totalCents, cart.productsCents, cart.delivery, cart.contact], ["Vase", 2000, 2000, { country: "PT", postcode: "1200-001", city: "Lisbon" }, undefined]);
  await c.install(code, man(["carts.read", "customers.read"], "1.0.2"));
  await v.checkout();
  const all = await last();
  assert.deepEqual([all.delivery, all.contact], [HOME, { name: "Ann", email: "ann@x.io" }]);
});

test("an addon that doesn't answer stops the checkout, unless the shop's settings say to go on without it", async () => {
  const c = await setup();
  const code = `export default { async checkout(ctx, c) { const { mode } = await ctx.settings.get(); if (mode === "throw") throw new Error("the carrier is down"); if (mode === "nonsense") return { charges: [{ kind: "gold", cents: 1 }] }; if (mode === "crash") process.abort(); return { charges: [{ kind: "delivery", cents: 500 }] }; } };`;
  await c.install(code, { capabilities: { checkout: ["charges"] }, checkout: { charges: [{ kind: "delivery", title: "Delivery" }] }, settings: "s.json" }, { "s.json": JSON.stringify({ type: "object", properties: { mode: { type: "string", default: "ok" } } }) });
  let version = (await c.api("GET", "/api/addons/acme.parcel/settings")).json().version;
  const mode = async (m: string) => { const r = await c.api("PUT", "/api/addons/acme.parcel/settings", { values: { mode: m }, secrets: {}, version }); assert.equal(r.statusCode, 200, r.body); version = r.json().settings.version; };
  const v = await withCart(c);
  let co = await v.details("ann@x.io");
  assert.deepEqual([co.ready, co.charges, co.payCents], [true, [{ kind: "delivery", label: "Delivery", cents: 500 }], 2500]);
  for (const [m, said] of [["throw", /the carrier is down/], ["nonsense", /the manifest has no charge of the kind "gold"/], ["crash", /stopped/]] as const) {
    await mode(m);
    co = await v.checkout();
    assert.deepEqual([co.ready, co.charges], [false, []], m);
    assert.match(co.problem, /try again in a few minutes/);
    assert.ok((await c.log()).some((l) => /couldn't answer in the checkout/.test(l) && said.test(l)), `${m}: ${await c.log()}`);
    const r = await v.place(co.quote);
    assert.deepEqual([r.statusCode, r.json().code], [503, "checkout_unavailable"], m);
  }
  assert.equal((await c.api("PATCH", "/api/settings", { checkout: { unavailable: { "acme.parcel": "skip" } } })).statusCode, 200);
  co = await v.checkout();
  assert.deepEqual([co.ready, co.problem, co.payCents], [true, null, 2000]);
  const id = (await v.place(co.quote)).json().id;
  assert.deepEqual((await c.api("GET", `/api/orders/${id}`)).json().withoutAddons, ["acme.parcel"], "the order says what is missing");
  // Turned off, it isn't missed at all.
  await c.api("PATCH", "/api/settings", { checkout: { unavailable: {} } });
  await c.api("POST", "/api/addons/acme.parcel/disable", {});
  await v.add(v.product.id);
  assert.equal((await v.details("ann@x.io")).ready, true);
});

test("what it said a moment ago still counts when it fails just while the order is placed", async () => {
  const c = await setup();
  await c.install(`export default { async checkout(ctx, c) { if (c.placing) throw new Error("gone"); return { charges: [{ kind: "delivery", cents: 500 }] }; } };`, { capabilities: { checkout: ["charges"] }, checkout: { charges: [{ kind: "delivery", title: "Delivery" }] } });
  const v = await withCart(c), co = await v.details("ann@x.io"), r = await v.place(co.quote);
  assert.equal(r.statusCode, 201, r.body);
  assert.equal((await c.api("GET", `/api/orders/${r.json().id}`)).json().total, 25);
});

test("steps can take the place of ours: what they provide is checked like what people type", async () => {
  const c = await setup();
  const code = `export default { async checkout(ctx, c) {
    const shop = c.values.pickup?.shop;
    return { steps: { pickup: { form: { required: ["shop"], properties: { shop: { type: "string", title: "Where", oneOf: [{ const: "chiado", title: "Chiado" }, { const: "bad", title: "Nowhere" }] } } }, provides: shop === "chiado" ? { line1: "Rua Garrett 1", postcode: "1200-203", city: "Lisbon", country: "PT" } : shop ? { city: "X" } : null } } };
  } };`;
  const man = { capabilities: { checkout: ["steps", "replaceSteps"] }, checkout: { steps: [{ id: "pickup", title: "Pick it up", replaces: "address" }] } };
  const accepted = await c.install(code, man);
  assert.ok(accepted.acceptedRisks.some((r: { id: string }) => r.id === "checkout:replaceSteps"));
  const v = await withCart(c), STEP = "acme.parcel:pickup";
  let co = await v.answer("contact", { name: "Ann", email: "ann@x.io" });
  assert.deepEqual(co.steps.map((s: { id: string }) => s.id), ["contact", STEP]);
  co = await v.answer(STEP, { shop: "bad" });
  assert.deepEqual([co.ready, stepOf(co, STEP).done], [false, false], "it provided something that isn't an address");
  co = await v.answer(STEP, { shop: "chiado" });
  assert.equal(co.ready, true);
  const o = (await c.api("GET", `/api/orders/${(await v.place(co.quote)).json().id}`)).json();
  assert.equal(o.customer.address, "Rua Garrett 1\n1200-203 Lisbon\nPortugal");
  // When it is off, our step is back.
  await c.api("POST", "/api/addons/acme.parcel/disable", {});
  assert.deepEqual((await v.checkout()).steps.map((s: { id: string }) => s.id), ["contact", "address"]);
});

test("several addons: each step where it wants to be, and nobody sees the answers of another", async () => {
  const c = await setup();
  const steps = (id: string, list: object[]) => ({ id, capabilities: { checkout: ["steps"], data: ["orders.read"] }, checkout: { steps: list }, events: ["order.placed"] });
  const code = `const form = { properties: { x: { type: "string", title: "X" } } };
    export default { async checkout(ctx, c) { await ctx.log.info("sees " + JSON.stringify(c.values)); return { steps: Object.fromEntries(STEPS.map((s) => [s, { form }])) }; },
    events: { async "order.placed"(ctx, e) { await ctx.log.info("order " + JSON.stringify((await ctx.orders.get(e.data.orderId)).answers)); } } };`;
  await c.install(code.replace("STEPS", '["one", "two"]'), steps("acme.first", [{ id: "two", title: "Two", after: "one" }, { id: "one", title: "One" }]));
  await c.install(code.replace("STEPS", '["hello", "late", "odd"]'), steps("acme.second", [{ id: "hello", title: "Hello", after: "start" }, { id: "late", title: "Late", after: "acme.first:one" }, { id: "odd", title: "Odd", after: "gone.away:step" }]));
  const v = await withCart(c), co = await v.checkout();
  const ids = co.steps.map((s: { id: string }) => s.id);
  assert.equal(ids[0], "acme.second:hello");
  assert.deepEqual([ids.indexOf("contact"), ids.indexOf("address")], [1, 2]);
  assert.ok(ids.indexOf("acme.first:one") < ids.indexOf("acme.second:late") && ids.includes("acme.first:two") && ids.includes("acme.second:odd"));
  await v.details("ann@x.io");
  let last = co;
  for (const id of ids) if (id.includes(":")) last = await v.answer(id, { x: id });
  assert.ok((await c.log("acme.first")).includes('sees {"two":{"x":"acme.first:two"},"one":{"x":"acme.first:one"}}') || (await c.log("acme.first")).some((l) => l.startsWith("sees") && l.includes("acme.first:one") && !l.includes("acme.second")));
  assert.equal((await v.place(last.quote)).statusCode, 201);
  for (let i = 0; i < 200 && !(await c.log("acme.first")).some((l) => l.startsWith("order")); i++) await new Promise((r) => setTimeout(r, 25));
  const told = (await c.log("acme.first")).find((l) => l.startsWith("order"))!;
  assert.match(told, /acme.first:one/);
  assert.doesNotMatch(told, /acme.second/);
});

test("orders from other systems go through the same steps, in one request", async () => {
  const c = await setup();
  await c.install(DELIVERY_CODE, DELIVERY);
  const p = await c.product({ name: "Vase", price: 20, stock: 5 });
  const order = (extra: object) => c.app.inject({ method: "POST", url: "/api/shop/orders", payload: { items: [{ productId: p.id, qty: 1 }], customer: { name: "Ann", email: "ann@x.io" }, ...extra } });
  const r = await order({ delivery: HOME });
  assert.deepEqual([r.statusCode, r.json().code, r.json().steps.map((s: { id: string; fields: { key: string }[] }) => [s.id, s.fields.map((f) => f.key)])], [409, "checkout_incomplete", [[STEP, ["service", "note"]]]]);
  const ok = await order({ delivery: HOME, answers: { [STEP]: { service: "express" } } });
  assert.deepEqual([ok.statusCode, ok.json().total, ok.json().chargesTotal], [201, 29.9, 9.9]);
  const text = await order({ customer: { name: "Ann", email: "ann@x.io", address: "1 Road, Lisbon" } });
  assert.deepEqual([text.statusCode, text.json().steps.map((s: { id: string }) => s.id)], [409, ["address"]], "an addon can't work with an address that is only a text");
  assert.equal((await order({ delivery: { ...HOME, country: "XX" }, answers: { [STEP]: { service: "express" } } })).statusCode, 409);
});

test("steps that require nothing: shoppers have to see them, other systems can leave them out", async () => {
  const c = await setup();
  await c.install(`export default { checkout: () => ({ steps: { gift: { form: { properties: { paper: { type: "string" } } } } } }) };`, { capabilities: { checkout: ["steps"] }, checkout: { steps: [{ id: "gift", title: "Gift" }] } });
  const v = await withCart(c), co = await v.details("ann@x.io");
  assert.deepEqual([co.ready, stepOf(co, "acme.parcel:gift").done], [false, false]);
  assert.equal((await v.answer("acme.parcel:gift", {})).ready, true);
  const order = (answers: object) => c.app.inject({ method: "POST", url: "/api/shop/orders", payload: { items: [{ productId: v.product.id, qty: 1 }], customer: { name: "Ann", email: "ann@x.io" }, delivery: HOME, answers } });
  assert.equal((await order({})).statusCode, 201);
  assert.equal((await order({ "acme.parcel:gift": { paper: 5 } })).statusCode, 409, "what they do send is checked");
});

test("placing twice gives one order; the address can be limited to countries; carts are checked before anything is placed", async () => {
  const c = await setup();
  const v = await withCart(c, 20, { stock: 3 });
  const co = await v.details("ann@x.io");
  const many = await Promise.all(Array.from({ length: 5 }, () => v.place(co.quote)));
  const ids = new Set(many.filter((r) => r.statusCode < 300).map((r) => r.json().id));
  assert.equal(ids.size, 1);
  assert.ok(many.every((r) => r.statusCode < 300 || r.json().code === "busy" || r.json().error === "Your cart is empty."), many.map((r) => r.body).join());
  assert.equal((await v.place(co.quote)).json().id, [...ids][0], "asking again gives the same order");
  assert.equal((await c.api("GET", "/api/orders")).json().length, 1);

  assert.equal((await c.api("PATCH", "/api/settings", { checkout: { countries: ["PT", "ES", "XX"] } })).statusCode, 400);
  assert.deepEqual((await c.api("PATCH", "/api/settings", { checkout: { countries: ["PT", "ES", "PT"] } })).json().checkout.countries, ["ES", "PT"]);
  await v.add(v.product.id, 2);
  assert.deepEqual((await v.checkout()).steps[1].fields[0].options.map((o: { value: string }) => o.value), ["PT", "ES"]);
  assert.equal((await v.call("PUT", "/api/shop/checkout/steps/address", { values: { ...HOME, country: "FR" } })).statusCode, 422);
  const noPostcode = await v.call("PUT", "/api/shop/checkout/steps/address", { values: { ...HOME, postcode: "" } });
  assert.deepEqual(noPostcode.json().fields, [{ field: "postcode", message: "is required" }]);
  await v.details("ann@x.io");
  // Someone else buys the last ones.
  const w = visitor(c.app);
  assert.equal((await w.call("POST", "/api/shop/cart/items", { productId: v.product.id, qty: 3 })).json().error, "Only 2 left.");
  await w.add(v.product.id, 1);
  await w.buy("bob@x.io");
  const now = await v.checkout();
  assert.deepEqual([now.ready, now.items[0].problem, now.problem], [false, "Only 1 left.", "Vase: Only 1 left. Please change your cart."]);
  assert.match((await v.call("PUT", `/api/shop/cart/items/${v.product.id}`, { qty: 5 })).json().error, /Only 1 left, and 2 are in your cart/);
  await v.ok("PUT", `/api/shop/cart/items/${v.product.id}`, { qty: 1 });
  assert.equal((await v.checkout()).ready, true, "the answers are still there");
});

test("answers an addon may give, and mistakes it is told about", () => {
  const a = { id: "acme.x", manifest: { checkout: { steps: [{ id: "s", title: "S" }], charges: [{ kind: "delivery", title: "Delivery" }] } } } as never;
  const ok = readAnswer(a, { steps: { s: { text: " Hi ", form: { properties: { a: { type: "boolean" } } }, data: { x: 1 } } }, charges: [{ kind: "delivery", cents: 0, label: "  " }] });
  assert.deepEqual([ok.steps[0].text, ok.steps[0].fields[0].key, ok.steps[0].data, ok.charges], ["Hi", "a", { x: 1 }, [{ addonId: "acme.x", kind: "delivery", label: "Delivery", amount: 0 }]]);
  for (const nothing of [null, undefined, {}, { steps: { s: { skip: true } } }, { steps: { s: null } }]) assert.deepEqual([readAnswer(a, nothing).steps[0].skip, readAnswer(a, nothing).charges], [true, []]);
  const bad: [unknown, RegExp][] = [
    ["x", /must be an object/], [{ step: {} }, /"step", which isn't known/], [{ steps: { other: {} } }, /no step "other"/], [{ steps: { s: { html: "<b>" } } }, /"html", which isn't known/],
    [{ steps: { s: { form: { properties: { a: { type: "file" } } } } } }, /steps\.s\.form\.a/], [{ steps: { s: { form: { properties: { a: { type: "string", writeOnly: true } } } } } }, /secrets/],
    [{ charges: [{ kind: "delivery", cents: -1 }] }, /0 or more/], [{ charges: [{ kind: "delivery", cents: 1.5 }] }, /whole number/], [{ charges: [{ kind: "delivery" }] }, /whole number/], [{ charges: [{ kind: "x", cents: 1 }] }, /no charge of the kind "x"/], [{ charges: {} }, /must be a list/],
    [{ steps: { s: { error: 5 } } }, /must be a text/], [{ steps: { s: { data: "x".repeat(200_001) } } }, /too big/],
  ];
  for (const [raw, message] of bad) assert.throws(() => readAnswer(a, raw), message, JSON.stringify(raw)?.slice(0, 80));
});
