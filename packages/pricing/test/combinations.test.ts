import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_COMBINATIONS, clash, combinations, price, worstCase, type Discount, type VoucherInfo } from "../src/index.ts";
import { NOW, input, line, offer } from "./helpers.ts";

const voucher = (code: string, discountId: string): VoucherInfo => ({ code, discountId, kind: "shared", usedCount: 0, assignedCustomerId: null });
const pct = (bp: number) => ({ type: "percent", bp }), standard = { tag: "delivery.standard", label: "Delivery", listCents: 600 };
const free = { target: { type: "costs", tags: ["delivery"] }, effect: pct(10000) };

test("two offers go together when both allow it and no group has both", () => {
  const sale = offer({}), welcome = offer({ trigger: "code", scope: "order" }), ship = offer({ ...free }), noCodes = offer({ together: { productCodes: false } });
  assert.deepEqual(clash(sale, welcome), { offerId: welcome.id }, "a code for products replaces the product offers unless the owner says otherwise");
  assert.deepEqual([clash(sale, ship), clash(welcome, ship)], [null, null], "free delivery goes with everything");
  assert.deepEqual(clash(noCodes, offer({ trigger: "code", together: { products: true } })), { offerId: noCodes.id }, "one side is enough to say no");
  assert.deepEqual(clash(offer({ groupIds: ["g1", "g2"] }), offer({ groupIds: ["g2"] })), { groupId: "g2" });
  assert.deepEqual(clash(offer({ trigger: "code" }), offer({ trigger: "code" }))?.hasOwnProperty("offerId"), true, "two codes for products never add up by default");
});

test("every combination is found once, and nothing can be added to any (against trying every subset)", () => {
  let seed = 7;
  const r = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
  for (let round = 0; round < 300; round++) {
    const offers = Array.from({ length: Math.floor(r() * 9) }, (_, i) => offer({ trigger: r() < 0.3 ? "code" : "automatic", ...(r() < 0.3 ? free : {}), together: { products: r() < 0.8, costs: r() < 0.9 }, groupIds: ["a", "b", "c"].filter(() => r() < 0.25) }, { id: `o${i}` }));
    const ok = (set: number[]) => set.every((i) => set.every((j) => i === j || !clash(offers[i], offers[j]))), all = offers.map((_, i) => i);
    const expected = Array.from({ length: 2 ** offers.length }, (_, m) => all.filter((i) => m & (1 << i))).filter((s) => ok(s) && !all.some((i) => !s.includes(i) && ok([...s, i])));
    const found = combinations(offers);
    assert.deepEqual([found.complete, found.sets.map(String).sort()], [true, expected.map(String).sort()]);
  }
});

test("winter sale and FREESHIP: both", () => {
  const sale = offer({ effect: pct(2000) }), ship = offer({ ...free, trigger: "code" });
  const r = price(input([line("a", 5000)], [sale, ship], { costs: [standard], codes: ["FREESHIP"], vouchers: [voucher("FREESHIP", ship.id)] }));
  assert.deepEqual([r.payCents, r.scenarios, r.applied.length], [4000, [], 2]);
});

test("WELCOME10 replaces the sale, free delivery from €45 stays with either if the products still reach it", () => {
  const sale = offer({ label: "Sale", effect: pct(1500) }), welcome = offer({ label: "Welcome", trigger: "code", scope: "order", effect: pct(1000) }), ship = offer({ label: "Free from 45", ...free, conditions: { minSubtotalCents: 4500 } });
  const inp = input([line("a", 5000)], [sale, welcome, ship], { costs: [standard], codes: ["WELCOME10"], vouchers: [voucher("WELCOME10", welcome.id)] });
  const r = price(inp);
  assert.deepEqual(r.scenarios.map((s) => [s.key, s.title, s.totalCents, s.best, s.selected]), [["automatic", "Automatic offers", 4250 + 600, false, false], ["code", "Code WELCOME10", 4500, true, true]], "with delivery, the smaller discount is the better price");
  assert.equal(r.payCents, 4500);
  const sold = price({ ...inp, selection: { scenario: "automatic" } });
  assert.deepEqual([sold.payCents, sold.applied.map((a) => a.label), sold.waiting[0].missingCents], [4850, ["Sale"], 250]);
  assert.deepEqual(price({ ...inp, costs: [] }).scenarios.find((s) => s.best)?.key, "automatic", "without delivery the sale is better");
});

test("only one of these: the best for the shopper, the others to choose from", () => {
  const bf = offer({ label: "Black Friday", effect: pct(3000), groupIds: ["g"] }), thanks = offer({ label: "Thank you", scope: "order", effect: { type: "amountOff", cents: 1000 }, groupIds: ["g"] }), anna = offer({ label: "Creator", trigger: "code", effect: pct(2500), together: { products: true }, groupIds: ["g"] }), small = offer({ label: "Small", target: { type: "products", productIds: ["b"] }, effect: pct(500) });
  const inp = input([line("a", 10000), line("b", 1000)], [bf, thanks, anna, small], { codes: ["ANNA"], vouchers: [voucher("ANNA", anna.id)] });
  const r = price(inp);
  // Black Friday beats "Small" on both products, so "Small" is only in the option where it does something.
  assert.deepEqual(r.scenarios.map((s) => [s.title, s.totalCents, s.best]), [["Black Friday", 7700, true], ["Creator (code ANNA)", 8250, false], ["Small + Thank you", 9950, false]]);
  assert.deepEqual(r.diagnostics.find((d) => d.discountId === anna.id), { discountId: anna.id, name: "Offer", reason: "other_scenario", stoppedBy: { discountId: bf.id, name: "Offer", groupId: "g" } });
  for (const s of r.scenarios) { const p = price({ ...inp, selection: { scenario: s.key } }); assert.deepEqual([p.payCents, p.scenarios.find((x) => x.selected)?.key], [s.totalCents, s.key]); }
  assert.equal(price({ ...inp, selection: { scenario: "gone" } }).payCents, 7700, "a choice that isn't there any more is the best one");
  assert.equal(price({ ...inp, lines: [line("a", 10000)], selection: { scenario: r.scenarios[1].key } }).payCents, 7500, "a choice stays when the cart changes");
});

test("an offer that stands alone", () => {
  const alone = offer({ label: "Clearance", target: { type: "products", productIds: ["a"] }, effect: pct(5000), together: { products: false } }), sale = offer({ label: "Sale", effect: pct(1000) });
  assert.deepEqual(price(input([line("a", 1000), line("b", 9000)], [alone, sale])).scenarios.map((s) => [s.title, s.totalCents]), [["Sale", 9000], ["Clearance", 9500]]);
  assert.deepEqual(price(input([line("b", 9000)], [alone, sale])).scenarios, [], "it does nothing here, so there is nothing to choose");
});

test("several codes: each does its part, and two codes for the same offer count once", () => {
  const welcome = offer({ trigger: "code", scope: "order", effect: pct(1000) }), ship = offer({ ...free, trigger: "code" }), other = offer({ trigger: "code", scope: "order", effect: pct(500) });
  const vouchers = [voucher("WELCOME10", welcome.id), voucher("FREESHIP", ship.id), voucher("OTHER5", other.id), voucher("WELCOME11", welcome.id)];
  const r = (codes: string[]) => price(input([line("a", 5000)], [welcome, ship, other], { costs: [standard], codes, vouchers }));
  assert.deepEqual([r(["WELCOME10", "FREESHIP"]).payCents, r(["WELCOME10", "FREESHIP"]).scenarios], [4500, []]);
  const three = r(["WELCOME10", "FREESHIP", "OTHER5"]);
  assert.deepEqual([three.payCents, three.scenarios.map((s) => s.title), three.rejectedCodes], [4500, ["Offer (code WELCOME10)", "Offer (code OTHER5)"], [{ code: "OTHER5", reason: "other_scenario" }]]);
  assert.deepEqual(r(["WELCOME10", "WELCOME11", "NOPE"]).rejectedCodes, [{ code: "WELCOME11", reason: "same_offer" }, { code: "NOPE", reason: "invalid" }]);
});

const groups = (n: number, each: number): Discount[] => Array.from({ length: n * each }, (_, i) => offer({ effect: pct(100 + i), target: { type: "products", productIds: [`p${Math.floor(i / each)}`] }, groupIds: [`g${i % n}`] }, { id: `x${String(i).padStart(3, "0")}` }));
test("too many combinations: still a price, quickly, and the owner can be told before", () => {
  const many = groups(5, 5), t = performance.now(), r = price(input(Array.from({ length: 5 }, (_, i) => line(`p${i}`, 5000)), many));
  assert.equal(r.tooMany, true);
  assert.ok(performance.now() - t < 2000);
  assert.equal(worstCase(many, null, NOW), MAX_COMBINATIONS + 1);
  assert.equal(worstCase(groups(3, 4), null, NOW), 64);
  assert.equal(worstCase([offer({}), offer({})], null, NOW), 1);
});

test("the worst case only counts what can come together", () => {
  const g = { groupIds: ["g"] }, client = (c: string) => offer({ ...g, audience: { type: "customers", customerIds: [c] } });
  assert.equal(worstCase(Array.from({ length: 300 }, (_, i) => client(`c${i}`)), null, NOW), 1, "each customer has one");
  assert.equal(worstCase([...Array.from({ length: 300 }, () => offer({ ...g, trigger: "code" })), offer(g)], null, NOW), 6, "a cart takes five codes");
  const winter = offer({ ...g, schedule: { start: "2026-12-01T00:00", end: "2026-12-31T00:00" } }), summer = offer({ ...g, schedule: { start: "2026-06-14T00:00", end: "2026-07-01T00:00" } });
  assert.deepEqual([worstCase([winter, summer], summer, NOW), worstCase([winter, summer, offer({ ...g, schedule: { start: "2026-06-20T00:00", end: "2026-12-05T00:00" } })], summer, NOW)], [1, 2]);
});
