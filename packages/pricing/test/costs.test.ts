import { test } from "node:test";
import assert from "node:assert/strict";
import { describeEffect, normalizeDiscount, price, type CostInput, type VoucherInfo } from "../src/index.ts";
import { NOW, guest, input, line, offer } from "./helpers.ts";

const standard: CostInput = { tag: "delivery.standard", label: "Delivery, standard", listCents: 590 }, express: CostInput = { tag: "delivery.express", label: "Delivery, express", listCents: 1250 }, wrap: CostInput = { tag: "wrapping", label: "Gift wrapping", listCents: 300 };
const on = (...tags: string[]) => ({ target: { type: "costs", tags } }), free = { effect: { type: "percent", bp: 10000 } };
const voucher = (code: string, discountId: string): VoucherInfo => ({ code, discountId, kind: "shared", usedCount: 0, assignedCustomerId: null });
const why = (r: ReturnType<typeof price>, id: string) => r.diagnostics.find((d) => d.discountId === id)?.reason;

test("an offer on a cost never touches products, and an offer on everything never touches a cost", () => {
  const sale = offer({ effect: { type: "percent", bp: 5000 } }), delivery = offer({ ...on("delivery"), ...free });
  const r = price(input([line("a", 2000)], [sale, delivery], { costs: [standard, wrap] }));
  assert.deepEqual([r.totalCents, r.discountCents, r.costs.map((c) => c.cents), r.costsCents, r.payCents], [1000, 1000, [0, 300], 300, 1300]);
  assert.deepEqual(r.applied.map((a) => [a.on, a.source, a.cents]), [["products", "shop", 1000], ["costs", "cost", 590]]);
  assert.deepEqual(r.costs[0], { ...standard, cents: 0, allocations: [{ discountId: delivery.id, cents: 590 }] });
  assert.deepEqual(r.lines[0].offers.map((o) => o.discountId), [sale.id], "the product only lists offers on products");
});

test("a tag covers everything under it, and a two-part tag only what was chosen", () => {
  const only = offer({ ...on("delivery.standard"), ...free });
  const pay = (c: CostInput) => price(input([line("a", 2000)], [only], { costs: [c] })).costsCents;
  assert.deepEqual([pay(standard), pay(express), pay({ ...standard, tag: "delivery" }), pay({ ...standard, tag: "delivery.standard-evening" }), pay({ ...standard, tag: "deliveryfee" })], [0, 1250, 590, 590, 590]);
  const all = offer({ ...on("delivery"), ...free });
  assert.equal(price(input([line("a", 2000)], [all], { costs: [{ ...standard, tag: "deliveryfee" }] })).costsCents, 590, "a tag isn't a beginning of a word");
});

test("one cost gets its best offer, never two; never below zero and never more expensive", () => {
  const five = offer({ ...on("delivery"), effect: { type: "amountOff", cents: 500 } }), fixed = offer({ ...on("delivery.express"), effect: { type: "fixedPrice", cents: 990 } });
  const r = (c: CostInput) => price(input([line("a", 2000)], [five, fixed], { costs: [c] }));
  assert.deepEqual([r(standard).costsCents, r(express).costsCents], [90, 750]);
  assert.equal(why(r(express), fixed.id), "better_offer");
  assert.equal(r({ ...standard, listCents: 200 }).costsCents, 0);
  assert.equal(price(input([line("a", 2000)], [fixed], { costs: [{ ...express, listCents: 700 }] })).costsCents, 700);
});

test("minimums look at the products after their offers; costs never count", () => {
  const from50 = offer({ ...on("delivery"), ...free, conditions: { minSubtotalCents: 5000 } }), sale = offer({ effect: { type: "percent", bp: 1000 } });
  assert.equal(price(input([line("a", 5200)], [from50], { costs: [standard] })).payCents, 5200);
  const r = price(input([line("a", 5200)], [from50, sale], { costs: [standard] }));
  assert.equal(r.payCents, 4680 + 590);
  assert.deepEqual(r.waiting, [{ discountId: from50.id, label: "Offer", tags: ["delivery"], missingCents: 320 }]);
  assert.equal(price(input([line("a", 4900)], [from50], { costs: [{ ...standard, listCents: 900 }] })).costsCents, 900);
});

test("a limit per order and a customer's budget hold for costs too", () => {
  const capped = offer({ ...on("delivery", "wrapping"), ...free, limits: { maxDiscountPerOrderCents: 400 } });
  const r = price(input([line("a", 2000)], [capped], { costs: [standard, wrap] }));
  assert.equal(r.costsCents, 890 - 400);
  const budget = offer({ ...on("delivery"), ...free, perCustomer: { maxAmountCents: 1000 } });
  const u = price(input([line("a", 2000)], [budget], { costs: [standard], shopper: { ...guest, identityId: "x" }, ledger: { identityOrders: 3, usage: { [budget.id]: { orders: 2, amountCents: 700 } } } }));
  assert.deepEqual([u.costsCents, u.applied[0].remaining], [290, { orders: null, amountCents: 0 }]);
  assert.equal(u.choices[0].totalIfToggled, 2590, "what it would cost if it is kept for later includes delivery");
});

test("a code for a cost: there now, still to come, or not on this order", () => {
  const d = offer({ ...on("delivery"), ...free, trigger: "code" }), more = { codes: ["FREESHIP"], vouchers: [voucher("FREESHIP", d.id)] };
  assert.deepEqual(price(input([line("a", 2000)], [d], { ...more, costs: [standard] })).applied.map((a) => [a.code, a.cents]), [["FREESHIP", 590]]);
  assert.deepEqual(price(input([line("a", 2000)], [d], { ...more, openTags: ["delivery"] })).rejectedCodes, [{ code: "FREESHIP", reason: "cost_later", tags: ["delivery"] }]);
  assert.deepEqual(price(input([line("a", 2000)], [d], { ...more, openTags: ["wrapping"] })).rejectedCodes, [{ code: "FREESHIP", reason: "no_cost", tags: ["delivery"] }]);
  assert.deepEqual(price(input([line("a", 2000)], [d], { ...more, costs: [wrap] })).rejectedCodes, [{ code: "FREESHIP", reason: "no_cost", tags: ["delivery"] }]);
});

test("what waits for its cost is said once, without offers that would be worse", () => {
  const free0 = offer({ label: "Free for members", ...on("delivery"), ...free }), from100 = offer({ label: "Free from 100", ...on("delivery"), ...free, conditions: { minSubtotalCents: 10000 } }), express5 = offer({ label: "Express", ...on("delivery.express"), effect: { type: "amountOff", cents: 500 }, conditions: { minQty: 3 } });
  const w = (ds: ReturnType<typeof offer>[], more: object) => price(input([line("a", 2000)], ds, more)).waiting.map((x) => [x.label, x.missingCents ?? x.minQty ?? null]);
  assert.deepEqual(w([from100, express5], { openTags: ["delivery"] }), [["Express", 3], ["Free from 100", 8000]]);
  assert.deepEqual(w([free0, from100, express5], { openTags: ["delivery"] }), [["Free for members", null]]);
  const code = offer({ ...on("delivery"), ...free, trigger: "code" });
  assert.deepEqual(w([from100, code], { openTags: ["delivery"], codes: ["FREESHIP"], vouchers: [voucher("FREESHIP", code.id)] }), [], "a code makes it free already");
  assert.deepEqual(w([from100], { openTags: [] }), [], "nothing adds delivery");
  assert.deepEqual(w([from100], { costs: [{ ...standard, listCents: 0 }] }), [], "it is free already");
});

test("everyone except some profiles", () => {
  const d = offer({ ...on("delivery"), ...free, audience: { type: "everyone", exceptProfileIds: ["trade"] } });
  const pay = (profileIds: string[], signedIn = true) => price(input([line("a", 2000)], [d], { costs: [standard], shopper: { ...guest, signedIn, profileIds } })).costsCents;
  assert.deepEqual([pay(["trade"]), pay(["vip"]), pay([], false)], [590, 0, 0]);
  assert.deepEqual(offer({ audience: { type: "everyone", exceptProfileIds: [] } }).audience, { type: "everyone" });
});

test("offers on costs are checked when saved", () => {
  const errors = (raw: object) => { try { normalizeDiscount({ name: "D", label: "D", effect: { type: "percent", bp: 100 }, ...raw }, { timezone: "UTC", now: NOW }); return []; } catch (e) { return (e as { errors: { field: string }[] }).errors.map((x) => x.field); } };
  for (const tags of [[], ["Delivery"], ["delivery."], ["a.b.c"], "delivery", [1]]) assert.deepEqual([...new Set(errors({ target: { type: "costs", tags } }))], ["target.tags"], JSON.stringify(tags));
  const d = offer({ ...on("delivery"), effect: { type: "fixedPrice", cents: 0 }, scope: "order", excludeProductIds: ["a"] });
  assert.deepEqual([d.scope, d.excludeProductIds, d.together], ["line", [], { products: true, productCodes: true, costs: true, costCodes: true }]);
  assert.deepEqual([describeEffect(d), describeEffect(offer({ ...on("delivery"), ...free })), describeEffect(offer({ ...on("delivery"), effect: { type: "amountOff", cents: 250 } })), describeEffect(offer({ ...on("delivery"), effect: { type: "fixedPrice", cents: 250 } }))], ["Free", "Free", "−€2.50", "€2.50"]);
});
