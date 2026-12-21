// The pricing engine: a pure, deterministic function from (cart, shopper, offers, time) to prices.
// The server uses it to charge; the backoffice uses the same code for previews. Browsers never compute prices.
//
// Rules (owner decision D3):
//  1. Line phase: for each cart line, the best (lowest) unit price among the matching per-item offers wins.
//  2. Order phase: the best automatic per-order offer, then the per-order offers of codes.
//  3. Cost phase: for each cost (delivery, wrapping…), the best matching offer wins. Minimums look at the products after
//     their offers. Offers on products never touch a cost, and costs never count towards a minimum.
//  4. Offers that don't go together (combinations.ts) lead to several possible totals: all are worked out, the best is
//     preselected, and the shopper can pick another one.
//  5. Offers with per-customer limits can be "saved for later" by the shopper (declined).
//  6. Budgets (max € per customer) and per-order caps apply the remainder (owner decision P-a).

import { clash, combinations, type Clash } from "./combinations.ts";
import { allocate, percentOf, type Cents } from "./money.ts";
import { covers, forCosts, type Discount, type DiscountData } from "./model.ts";

export type Source = "shop" | "product" | "category" | "customer" | "profile" | "code" | "cost";
export interface OfferRef { discountId: string; label: string; source: Source; sourceLabel?: string }

export interface LineInput {
  productId: string; categoryId: string | null; listCents: Cents; qty: number; name?: string;
  /**
   * "targeted": only offers that name this product apply (bundles by default: a bundle is already a deal, so
   * shop-wide and category offers don't stack on it). "all" (default): every matching offer applies.
   */
  offerScope?: "all" | "targeted";
}
/** Something the order costs on top of its products, by what it is for: "delivery" or "delivery.express". */
export interface CostInput { tag: string; label: string; listCents: Cents }
export interface Shopper {
  /** Hash of the normalised email; null while unknown (a guest who hasn't typed an email yet). */
  identityId: string | null;
  customerId: string | null;
  signedIn: boolean;
  profileIds: string[];
}
export interface VoucherInfo { code: string; discountId: string; kind: "shared" | "single"; usedCount: number; assignedCustomerId: string | null }
export interface Usage { orders: number; amountCents: Cents }
export interface Ledger {
  /** Non-cancelled orders placed by this identity; null = unknown (checked at checkout). */
  identityOrders: number | null;
  /** Per-discount usage by this identity. */
  usage: Record<string, Usage>;
}
export interface Selection { scenario?: string | null; declined?: string[] }

export interface PriceInput {
  now: number;
  lines: LineInput[];
  costs?: CostInput[];
  /** What the order may still cost later on: offers for these wait instead of being refused. */
  openTags?: string[];
  shopper: Shopper;
  discounts: Discount[];
  /** Codes in the cart (normalised). */
  codes?: string[];
  /** Voucher records for those codes; unknown codes are simply absent. */
  vouchers?: VoucherInfo[];
  ledger?: Ledger;
  selection?: Selection;
  /** Shopper-facing profile labels, for transparency ("Trade member price"). */
  profileLabels?: Record<string, string>;
}

export type LineOfferStatus = "applied" | "better_offer_applied" | "declined" | "not_in_scenario" | "condition";
export interface LineOffer extends OfferRef {
  unitCents: Cents;
  status: LineOfferStatus;
  pending: boolean;
  condition?: { minSubtotalCents?: Cents; minQty?: number };
  endsAt: string | null;
}
export interface LineResult {
  productId: string;
  name?: string;
  qty: number;
  listCents: Cents;
  lineListCents: Cents;
  lineCents: Cents;
  /** Rounded display value; `lineCents` is authoritative. */
  unitCents: Cents;
  appliedFrom: OfferRef | null;
  offers: LineOffer[];
  allocations: { discountId: string; cents: Cents }[];
}
export interface CostResult extends CostInput {
  /** What is left to pay for it. */
  cents: Cents;
  allocations: { discountId: string; cents: Cents }[];
}
export interface AppliedOffer extends OfferRef {
  on: "products" | "costs";
  scope: "line" | "order";
  code?: string;
  cents: Cents;
  pending: boolean;
  endsAt: string | null;
  /** What is left for this shopper after this order (only for offers with per-customer limits). */
  remaining?: { orders: number | null; amountCents: Cents | null };
}
/** One of the possible combinations of offers. With one code against automatic offers the keys are "automatic" and "code". */
export interface Scenario { key: string; title: string; totalCents: Cents; savingsCents: Cents; best: boolean; selected: boolean; appliedIds: string[] }
export interface DeclineChoice extends OfferRef { declined: boolean; totalIfToggled: Cents; currentTotal: Cents }
export type PublicReason = "invalid" | "min_subtotal" | "min_qty" | "no_matching_items" | "other_scenario" | "better_offer" | "same_offer" | "no_cost" | "cost_later";
export interface RejectedCode { code: string; reason: PublicReason; missingCents?: Cents; minQty?: number; tags?: string[] }
/** An automatic offer on a cost that isn't there yet, or that needs a bigger order. */
export interface WaitingOffer { discountId: string; label: string; tags: string[]; missingCents?: Cents; minQty?: number }
export type Reason =
  | "applied" | "paused" | "archived" | "not_started" | "expired" | "audience" | "sign_in_required" | "code_missing" | "code_used"
  | "code_not_yours" | "used_up" | "limit_orders" | "limit_budget" | "first_orders_only" | "no_matching_items" | "min_subtotal"
  | "min_qty" | "declined" | "other_scenario" | "better_offer" | "no_effect" | "no_cost" | "cost_later";
/** `stoppedBy`: the offer it doesn't go with, and the group or the offer that says so. */
export interface Diagnostic { discountId: string; name: string; reason: Reason; stoppedBy?: { discountId: string; name: string } & Clash }

export interface PricingResult {
  lines: LineResult[];
  /** The products: before offers, taken off, after offers. */
  subtotalCents: Cents;
  discountCents: Cents;
  totalCents: Cents;
  costs: CostResult[];
  costsCents: Cents;
  /** Products and costs. */
  payCents: Cents;
  applied: AppliedOffer[];
  /** The possible combinations when there are several that save something; otherwise empty. Totals include costs. */
  scenarios: Scenario[];
  waiting: WaitingOffer[];
  /** The codes that can be used on this cart, applied or not. */
  choiceCodes: { discountId: string; code: string }[];
  /** Offers the shopper may save for later (or use again). */
  choices: DeclineChoice[];
  rejectedCodes: RejectedCode[];
  /** True when some applied offer depends on per-customer checks that run at checkout. */
  pending: boolean;
  /** Fingerprint of the selected result, used to detect price changes between cart and checkout. */
  quote: string;
  /** Internal explanation per offer (admin simulator only, never sent to shoppers). */
  diagnostics: Diagnostic[];
  /** There were more combinations than are compared: the best one of those is used. */
  tooMany: boolean;
}

// ---------------------------------------------------------------------------------------------------------------

interface Candidate {
  d: Discount;
  code?: string;
  pending: boolean;
  /** Remaining cap in cents from the per-customer budget (null = no budget). */
  budget: Cents | null;
}

/** Whether an offer's target covers a line, ignoring `offerScope`. */
const inTarget = (d: DiscountData, l: LineInput): boolean => {
  if (d.excludeProductIds.includes(l.productId)) return false;
  const t = d.target;
  if (t.type === "all") return true;
  if (t.type === "products") return t.productIds.includes(l.productId);
  return t.type === "categories" && l.categoryId != null && t.categoryIds.includes(l.categoryId);
};
/** Whether an offer is for this cost. */
const onCost = (d: DiscountData, tag: string): boolean => d.target.type === "costs" && d.target.tags.some((t) => covers(t, tag));
/** Whether an offer is for something that may still come. */
const mayCome = (d: DiscountData, open: string[]): boolean => d.target.type === "costs" && d.target.tags.some((t) => open.some((o) => covers(t, o) || covers(o, t)));
/** Whether an offer discounts a line. Used by both the line and the order phase, so `offerScope` applies to both. */
const matches = (d: DiscountData, l: LineInput): boolean =>
  l.offerScope === "targeted" ? d.target.type === "products" && d.target.productIds.includes(l.productId) && !d.excludeProductIds.includes(l.productId) : inTarget(d, l);
/**
 * Whether a line counts towards an offer's minimums (order value, quantity). A bundle that only takes its own offers
 * isn't discounted by a shop-wide or category offer, but it still counts towards "orders over €X" (owner answer Q-3).
 */
const counts = (d: DiscountData, l: LineInput): boolean => inTarget(d, l) || matches(d, l);

const unitPrice = (d: DiscountData, list: Cents): Cents => {
  const e = d.effect;
  if (e.type === "percent") return Math.max(0, list - percentOf(list, e.bp));
  if (e.type === "amountOff") return Math.max(0, list - e.cents);
  return Math.min(list, e.cents);
};

function sourceOf(d: DiscountData, shopper: Shopper, labels: Record<string, string>): Pick<OfferRef, "source" | "sourceLabel"> {
  if (d.trigger === "code") return { source: "code" };
  if (d.audience.type === "customers") return { source: "customer" };
  if (d.audience.type === "profiles") {
    const id = d.audience.profileIds.find((p) => shopper.profileIds.includes(p)) ?? d.audience.profileIds[0];
    return { source: "profile", ...(labels[id] ? { sourceLabel: labels[id] } : {}) };
  }
  if (forCosts(d)) return { source: "cost" };
  if (d.target.type === "products") return { source: "product" };
  if (d.target.type === "categories") return { source: "category" };
  return { source: "shop" };
}

/** Is `d` usable by this shopper right now, ignoring cart-dependent conditions? */
function baseEligibility(d: Discount, input: PriceInput, code: string | undefined, voucher: VoucherInfo | undefined): { ok: true; pending: boolean; budget: Cents | null } | { ok: false; reason: Reason } {
  const { now, shopper } = input;
  if (d.status === "archived") return { ok: false, reason: "archived" };
  if (d.status === "paused") return { ok: false, reason: "paused" };
  if (now < Date.parse(d.startsAt)) return { ok: false, reason: "not_started" };
  if (d.endsAt && now >= Date.parse(d.endsAt)) return { ok: false, reason: "expired" };
  if (d.audience.type === "customers" && !(shopper.signedIn && shopper.customerId && d.audience.customerIds.includes(shopper.customerId))) return { ok: false, reason: "audience" };
  if (d.audience.type === "profiles" && !(shopper.signedIn && d.audience.profileIds.some((p) => shopper.profileIds.includes(p)))) return { ok: false, reason: "audience" };
  if (d.audience.type === "everyone" && shopper.signedIn && d.audience.exceptProfileIds?.some((p) => shopper.profileIds.includes(p))) return { ok: false, reason: "audience" };
  if (d.access.requiresSignIn && !shopper.signedIn) return { ok: false, reason: "sign_in_required" };
  if (d.trigger === "code") {
    if (!code || !voucher) return { ok: false, reason: "code_missing" };
    if (voucher.kind === "single" && voucher.usedCount >= 1) return { ok: false, reason: "code_used" };
    if (voucher.assignedCustomerId && !(shopper.signedIn && shopper.customerId === voucher.assignedCustomerId)) return { ok: false, reason: "code_not_yours" };
  }
  if (d.limits.totalUses != null && d.usedCount >= d.limits.totalUses) return { ok: false, reason: "used_up" };
  const pc = d.perCustomer;
  const limited = pc.maxOrders != null || pc.maxAmountCents != null || pc.firstOrders != null;
  let pending = false, budget: Cents | null = null;
  if (limited) {
    const known = shopper.identityId != null && input.ledger != null;
    const usage = input.ledger?.usage[d.id] ?? { orders: 0, amountCents: 0 };
    if (!known) pending = true;
    if (pc.maxOrders != null && known && usage.orders >= pc.maxOrders) return { ok: false, reason: "limit_orders" };
    if (pc.maxAmountCents != null) {
      budget = Math.max(0, pc.maxAmountCents - (known ? usage.amountCents : 0));
      if (budget <= 0) return { ok: false, reason: "limit_budget" };
    }
    if (pc.firstOrders != null) {
      const orders = input.ledger?.identityOrders;
      if (known && orders != null && orders >= pc.firstOrders) return { ok: false, reason: "first_orders_only" };
      if (orders == null) pending = true;
    }
  }
  return { ok: true, pending, budget };
}

interface Run {
  lines: LineResult[];
  costs: CostResult[];
  payCents: Cents;
  applied: AppliedOffer[];
  totalCents: Cents;
  subtotalCents: Cents;
  /** Why each candidate was not applied in this run. */
  notApplied: Map<string, Reason>;
  conditionMisses: Map<string, { reason: "min_subtotal" | "min_qty" | "no_matching_items"; missingCents?: Cents; minQty?: number }>;
}
/** What a per-item offer asks of the cart, measured on list prices. Null: it is met. */
function missedOnList(d: DiscountData, lines: LineInput[]): { reason: "min_subtotal" | "min_qty" | "no_matching_items"; missingCents?: Cents; minQty?: number } | null {
  if (!forCosts(d) && !lines.some((l) => matches(d, l))) return { reason: "no_matching_items" };
  const m = forCosts(d) ? lines : lines.filter((l) => counts(d, l));
  const qty = m.reduce((a, l) => a + l.qty, 0), sub = m.reduce((a, l) => a + l.listCents * l.qty, 0);
  const { minQty, minSubtotalCents } = d.conditions;
  if (minQty != null && qty < minQty) return { reason: "min_qty", minQty };
  if (minSubtotalCents != null && sub < minSubtotalCents) return { reason: "min_subtotal", missingCents: minSubtotalCents - sub };
  return null;
}
/** Whether an offer could lower anything in this cart, whatever it is combined with. Offers only ever lower prices. */
function canMatter(c: Candidate, input: PriceInput): boolean {
  if (missedOnList(c.d, input.lines)) return false;
  if (forCosts(c.d)) return (input.costs ?? []).some((x) => onCost(c.d, x.tag) && unitPrice(c.d, x.listCents) < x.listCents);
  return input.lines.some((l) => matches(c.d, l) && l.listCents > 0 && (c.d.scope === "order" || unitPrice(c.d, l.listCents) < l.listCents));
}

/** Prices the cart with the given candidates (already filtered for scenario and declines). */
function run(input: PriceInput, cands: Candidate[], all: Candidate[], status: (c: Candidate) => LineOfferStatus | null): Run {
  const labels = input.profileLabels ?? {};
  const lines = input.lines;
  const notApplied = new Map<string, Reason>();
  const conditionMisses: Run["conditionMisses"] = new Map();
  const ref = (c: Candidate): OfferRef => ({ discountId: c.d.id, label: c.d.label, ...sourceOf(c.d, input.shopper, labels) });

  // Cart-dependent conditions for per-item offers are measured on list prices of the matching lines.
  const lineCondOk = (c: Candidate): boolean => { const miss = missedOnList(c.d, lines); if (miss) conditionMisses.set(c.d.id, miss); return !miss; };

  // ---- line phase ----
  const perItem = cands.filter((c) => c.d.scope === "line" && !forCosts(c.d)), lineCands = perItem.filter(lineCondOk);
  const lineCondFailed = new Set(perItem.filter((c) => !lineCands.includes(c)).map((c) => c.d.id));
  const winners: (Candidate | null)[] = lines.map((l) => {
    let best: Candidate | null = null, bestUnit = l.listCents;
    for (const c of lineCands) {
      if (!matches(c.d, l)) continue;
      const u = unitPrice(c.d, l.listCents);
      if (u < bestUnit || (u === bestUnit && best && u < l.listCents && (c.d.priority > best.d.priority || (c.d.priority === best.d.priority && c.d.id < best.d.id)))) { best = c; bestUnit = u; }
    }
    return best;
  });
  // Per-line discount amounts, then caps (budget remainder, per-order max) per winning offer.
  const lineDisc = lines.map((l, i) => (winners[i] ? (l.listCents - unitPrice(winners[i]!.d, l.listCents)) * l.qty : 0));
  for (const c of lineCands) {
    const idx = lines.map((_, i) => i).filter((i) => winners[i] === c);
    if (!idx.length) continue;
    const total = idx.reduce((a, i) => a + lineDisc[i], 0);
    const cap = Math.min(c.budget ?? Infinity, c.d.limits.maxDiscountPerOrderCents ?? Infinity);
    if (total > cap) {
      const parts = allocate(cap, idx.map((i) => lineDisc[i]));
      idx.forEach((i, k) => { lineDisc[i] = parts[k]; });
    }
  }
  const out: LineResult[] = lines.map((l, i) => {
    const lineList = l.listCents * l.qty;
    const w = winners[i];
    const offers: LineOffer[] = all.filter((c) => c.d.scope === "line" && matches(c.d, l)).map((c) => {
      const won = c === w && lineDisc[i] > 0;
      const st: LineOfferStatus = won ? "applied" : status(c) ?? (lineCondFailed.has(c.d.id) ? "condition" : "better_offer_applied");
      const miss = conditionMisses.get(c.d.id);
      return {
        ...ref(c), unitCents: unitPrice(c.d, l.listCents), status: st, pending: c.pending, endsAt: c.d.endsAt,
        ...(st === "condition" && miss ? { condition: { ...(c.d.conditions.minSubtotalCents != null ? { minSubtotalCents: c.d.conditions.minSubtotalCents } : {}), ...(c.d.conditions.minQty != null ? { minQty: c.d.conditions.minQty } : {}) } } : {}),
      };
    }).sort((a, b) => a.unitCents - b.unitCents || a.discountId.localeCompare(b.discountId));
    return {
      productId: l.productId, ...(l.name !== undefined ? { name: l.name } : {}), qty: l.qty, listCents: l.listCents, lineListCents: lineList,
      lineCents: lineList - lineDisc[i], unitCents: Math.round((lineList - lineDisc[i]) / l.qty),
      appliedFrom: w && lineDisc[i] > 0 ? ref(w) : null, offers,
      allocations: w && lineDisc[i] > 0 ? [{ discountId: w.d.id, cents: lineDisc[i] }] : [],
    };
  });

  const applied: AppliedOffer[] = [];
  for (const c of lineCands) {
    const cents = out.reduce((a, l) => a + l.allocations.filter((x) => x.discountId === c.d.id).reduce((s, x) => s + x.cents, 0), 0);
    if (cents > 0) applied.push({ ...ref(c), on: "products", scope: "line", ...(c.code ? { code: c.code } : {}), cents, pending: c.pending, endsAt: c.d.endsAt });
    else if (!lineCondFailed.has(c.d.id)) notApplied.set(c.d.id, lines.some((l) => matches(c.d, l)) ? (lines.some((l, i) => matches(c.d, l) && unitPrice(c.d, l.listCents) < l.listCents && winners[i] !== c) ? "better_offer" : "no_effect") : "no_matching_items");
  }
  for (const id of lineCondFailed) notApplied.set(id, conditionMisses.get(id)?.reason ?? "no_matching_items");

  // ---- order phase ----
  const orderAmount = (c: Candidate): { cents: Cents; idx: number[] } | null => {
    // Lines the offer discounts, and lines that count towards its minimums (those plus bundles that skip it, Q-3).
    const idx = out.map((_, i) => i).filter((i) => matches(c.d, lines[i]) && out[i].lineCents > 0);
    if (!idx.length) { conditionMisses.set(c.d.id, { reason: "no_matching_items" }); return null; }
    const counted = out.map((_, i) => i).filter((i) => counts(c.d, lines[i]));
    const base = idx.reduce((a, i) => a + out[i].lineCents, 0);
    const countedValue = counted.reduce((a, i) => a + out[i].lineCents, 0);
    const qty = counted.reduce((a, i) => a + lines[i].qty, 0);
    const { minQty, minSubtotalCents } = c.d.conditions;
    if (minQty != null && qty < minQty) { conditionMisses.set(c.d.id, { reason: "min_qty", minQty }); return null; }
    if (minSubtotalCents != null && countedValue < minSubtotalCents) { conditionMisses.set(c.d.id, { reason: "min_subtotal", missingCents: minSubtotalCents - countedValue }); return null; }
    const e = c.d.effect;
    let cents = e.type === "percent" ? percentOf(base, e.bp) : e.type === "amountOff" ? Math.min(e.cents, base) : 0;
    cents = Math.min(cents, c.budget ?? Infinity, c.d.limits.maxDiscountPerOrderCents ?? Infinity, base);
    return { cents, idx };
  };
  const applyOrder = (c: Candidate, r: { cents: Cents; idx: number[] }) => {
    const parts = allocate(r.cents, r.idx.map((i) => out[i].lineCents));
    r.idx.forEach((i, k) => {
      if (!parts[k]) return;
      out[i].lineCents -= parts[k];
      out[i].unitCents = Math.round(out[i].lineCents / out[i].qty);
      out[i].allocations.push({ discountId: c.d.id, cents: parts[k] });
    });
    applied.push({ ...ref(c), on: "products", scope: "order", ...(c.code ? { code: c.code } : {}), cents: r.cents, pending: c.pending, endsAt: c.d.endsAt });
  };
  const orderCands = cands.filter((c) => c.d.scope === "order");
  // best automatic per-order offer
  let bestAuto: { c: Candidate; r: { cents: Cents; idx: number[] } } | null = null;
  for (const c of orderCands.filter((x) => x.d.trigger === "automatic")) {
    const r = orderAmount(c);
    if (!r) { notApplied.set(c.d.id, conditionMisses.get(c.d.id)!.reason); continue; }
    if (r.cents <= 0) { notApplied.set(c.d.id, "no_effect"); continue; }
    if (!bestAuto || r.cents > bestAuto.r.cents || (r.cents === bestAuto.r.cents && (c.d.priority > bestAuto.c.d.priority || (c.d.priority === bestAuto.c.d.priority && c.d.id < bestAuto.c.d.id)))) {
      if (bestAuto) notApplied.set(bestAuto.c.d.id, "better_offer");
      bestAuto = { c, r };
    } else notApplied.set(c.d.id, "better_offer");
  }
  if (bestAuto) applyOrder(bestAuto.c, bestAuto.r);
  for (const c of orderCands.filter((x) => x.d.trigger === "code")) {
    const r = orderAmount(c);
    if (!r) { notApplied.set(c.d.id, conditionMisses.get(c.d.id)!.reason); continue; }
    if (r.cents <= 0) { notApplied.set(c.d.id, "no_effect"); continue; }
    applyOrder(c, r);
  }

  const subtotalCents = out.reduce((a, l) => a + l.lineListCents, 0);
  const totalCents = out.reduce((a, l) => a + l.lineCents, 0);

  // ---- cost phase ----
  const qty = lines.reduce((a, l) => a + l.qty, 0), given = input.costs ?? [];
  const costCands = cands.filter((c) => {
    if (!forCosts(c.d)) return false;
    const { minQty, minSubtotalCents } = c.d.conditions;
    const miss = minQty != null && qty < minQty ? { reason: "min_qty" as const, minQty } : minSubtotalCents != null && totalCents < minSubtotalCents ? { reason: "min_subtotal" as const, missingCents: minSubtotalCents - totalCents } : null;
    if (miss) { conditionMisses.set(c.d.id, miss); notApplied.set(c.d.id, miss.reason); return false; }
    if (given.some((x) => onCost(c.d, x.tag))) return true;
    notApplied.set(c.d.id, mayCome(c.d, input.openTags ?? []) ? "cost_later" : "no_cost");
    return false;
  });
  const first = (a: Candidate, b: Candidate | null) => !b || a.d.priority > b.d.priority || (a.d.priority === b.d.priority && a.d.id < b.d.id);
  const wins = given.map((x) => {
    let best: Candidate | null = null, left = x.listCents;
    for (const c of costCands) if (onCost(c.d, x.tag)) { const u = unitPrice(c.d, x.listCents); if (u < left || (u === left && best && first(c, best))) { best = c; left = u; } }
    return { c: best, off: x.listCents - left };
  });
  for (const c of costCands) {
    const mine = wins.filter((w) => w.c === c), total = mine.reduce((n, w) => n + w.off, 0), cap = Math.min(c.budget ?? Infinity, c.d.limits.maxDiscountPerOrderCents ?? Infinity);
    if (total > cap) { const parts = allocate(cap, mine.map((w) => w.off)); mine.forEach((w, k) => { w.off = parts[k]; }); }
    const cents = mine.reduce((n, w) => n + w.off, 0);
    if (cents > 0) applied.push({ ...ref(c), on: "costs", scope: "line", ...(c.code ? { code: c.code } : {}), cents, pending: c.pending, endsAt: c.d.endsAt });
    else notApplied.set(c.d.id, given.some((x) => onCost(c.d, x.tag) && unitPrice(c.d, x.listCents) < x.listCents) ? "better_offer" : "no_effect");
  }
  const costs = given.map((x, i): CostResult => ({ ...x, cents: x.listCents - wins[i].off, allocations: wins[i].off > 0 ? [{ discountId: wins[i].c!.d.id, cents: wins[i].off }] : [] }));
  return { lines: out, costs, applied, subtotalCents, totalCents, payCents: totalCents + costs.reduce((n, x) => n + x.cents, 0), notApplied, conditionMisses };
}

/** Small non-cryptographic hash (cyrb53): the quote only detects changes, it is never trusted for prices. */
function fingerprint(s: string): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) { const ch = s.charCodeAt(i); h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677); }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

export function price(input: PriceInput): PricingResult {
  return priceWith(input, true);
}

function priceWith(input: PriceInput, withChoices: boolean): PricingResult {
  for (const l of input.lines) {
    if (!Number.isInteger(l.listCents) || l.listCents < 0 || !Number.isInteger(l.qty) || l.qty < 1) throw new Error("invalid cart line");
  }
  for (const c of input.costs ?? []) if (!Number.isInteger(c.listCents) || c.listCents < 0) throw new Error("invalid cost");
  const discounts = [...input.discounts].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const codes = input.codes ?? [], vouchers = codes.map((c) => input.vouchers?.find((v) => v.code === c));
  const declined = new Set(input.selection?.declined ?? []);
  const diag = new Map<string, Reason>();

  const eligible: Candidate[] = [];
  for (const d of discounts) {
    // An offer counts once, with the first of its codes that can be used.
    const mine = d.trigger === "code" ? vouchers.filter((v) => v?.discountId === d.id) : [undefined];
    const tries = (mine.length ? mine : [undefined]).map((v) => ({ v, e: baseEligibility(d, input, v?.code, v) })), ok = tries.find((t) => t.e.ok);
    if (!ok || !ok.e.ok) { const e = tries[0].e; if (!e.ok) diag.set(d.id, e.reason); continue; }
    eligible.push({ d, ...(ok.v ? { code: ok.v.code } : {}), pending: ok.e.pending, budget: ok.e.budget });
  }
  const isDeclined = (c: Candidate) => c.d.declinable && declined.has(c.d.id);

  // Only offers that could lower something can make a difference between combinations. The others are in each of them,
  // so that there is a reason why they don't apply.
  const usable = eligible.filter((c) => !isDeclined(c)), relevant = usable.filter((c) => canMatter(c, input)), idle = usable.filter((c) => !relevant.includes(c));
  let order = relevant, found = combinations(relevant.map((c) => c.d));
  if (!found.complete) {
    // Too many to compare them all: the offers that save the most on their own come first.
    const alone = new Map(relevant.map((c) => [c, run(input, [c], [c], () => null).payCents]));
    order = [...relevant].sort((a, b) => alone.get(a)! - alone.get(b)! || (a.d.id < b.d.id ? -1 : 1));
    found = combinations(order.map((c) => c.d));
  }
  // A combination is known by the offers that were decided between, so that a choice survives changes to the cart.
  const decided = found.sets.length > 1 ? new Set(order.filter((c) => usable.some((x) => x !== c && clash(c.d, x.d)))) : new Set<Candidate>();
  const runs = found.sets.map((set) => {
    const members = set.map((i) => order[i]), include = new Set([...members, ...idle]);
    const r = run(input, eligible.filter((c) => include.has(c)), eligible, (c) => (isDeclined(c) ? "declined" : include.has(c) ? null : "not_in_scenario"));
    const ids = r.applied.map((a) => a.discountId).sort();
    return { include, r, key: fingerprint(members.filter((c) => decided.has(c)).map((c) => c.d.id).sort().join()), ids, applied: ids.join(), codes: r.applied.filter((a) => a.code).length };
  });
  // The cheapest; between equal ones, the one that uses up fewer codes.
  const byPrice = [...runs].sort((a, b) => a.r.payCents - b.r.payCents || a.codes - b.codes || (a.applied < b.applied ? -1 : a.applied > b.applied ? 1 : 0) || (a.key < b.key ? -1 : 1)), best = byPrice[0];

  // What there is to choose from: combinations that save something, each once, and none that is only a part of a better one.
  const options = byPrice.filter((x, i) => x.ids.length && byPrice.findIndex((y) => y.applied === x.applied) === i)
    .filter((x, _i, all) => !all.some((y) => y !== x && y.r.payCents <= x.r.payCents && y.ids.length > x.ids.length && x.ids.every((id) => y.ids.includes(id))));
  const want = input.selection?.scenario, either = options.length > 1;
  const same = (x: (typeof runs)[number] | undefined) => x && options.find((o) => o.applied === x.applied);
  const wanted = !either || !want ? undefined : want === "automatic" ? options.find((o) => !o.codes) : want === "code" ? options.find((o) => o.codes) : same(runs.find((x) => x.key === want));
  const chosen = wanted ?? best, r = chosen.r;
  // One code against the automatic offers is what most choices are, and has names that stay the same.
  const codeOr = options.length === 2 && options.filter((o) => o.codes).length === 1;
  const common = (id: string) => options.every((o) => o.ids.includes(id));
  const nameOf = (o: (typeof runs)[number]) => {
    if (codeOr && !o.codes) return "Automatic offers";
    const own = o.r.applied.filter((a) => !common(a.discountId));
    if (codeOr) return own.filter((a) => a.code).map((a) => `Code ${a.code}`).join(" + ");
    return own.map((a) => (a.code ? `${a.label} (code ${a.code})` : a.label)).join(" + ");
  };
  // The automatic side first, then the best price first.
  const listed = codeOr ? [...options].sort((a, b) => a.codes - b.codes) : options.slice(0, 6);
  if (either && !listed.some((o) => o.applied === chosen.applied)) listed.push(options.find((o) => o.applied === chosen.applied)!);
  const scenarios: Scenario[] = either ? listed.map((o) => ({
    key: codeOr ? (o.codes ? "code" : "automatic") : o.key, title: nameOf(o), totalCents: o.r.payCents, savingsCents: listSum(o.r) - o.r.payCents,
    best: o.applied === best.applied, selected: o.applied === chosen.applied, appliedIds: o.r.applied.map((a) => a.discountId),
  })) : [];

  // Diagnostics for everything that was eligible. For an offer outside the chosen combination: why it saves nothing in
  // its own, or "other_scenario" and what it doesn't go with.
  const misses = new Map(r.conditionMisses), stopped = new Map<string, NonNullable<Diagnostic["stoppedBy"]>>();
  for (const c of eligible) {
    const id = c.d.id;
    if (chosen.ids.includes(id)) diag.set(id, "applied");
    else if (isDeclined(c)) diag.set(id, "declined");
    else if (chosen.include.has(c)) {
      diag.set(id, r.notApplied.get(id) ?? "better_offer");
      // What it still needs is measured without the offers it would replace.
      const alone = chosen.ids.some((a) => clash(c.d, discounts.find((x) => x.id === a)!)) ? missedOnList(c.d, input.lines) : null;
      if (alone) { diag.set(id, alone.reason); misses.set(id, alone); }
    }
    else {
      const own = runs.filter((x) => x.include.has(c)), some = own.find((x) => x.ids.includes(id)) ?? own[0];
      if (some && !some.ids.includes(id)) {
        diag.set(id, some.r.notApplied.get(id) ?? "better_offer");
        const m = some.r.conditionMisses.get(id);
        if (m) misses.set(id, m);
        continue;
      }
      diag.set(id, "other_scenario");
      for (const a of chosen.ids) { const d = discounts.find((x) => x.id === a)!, why = clash(c.d, d); if (why) { stopped.set(id, { discountId: d.id, name: d.name, ...why }); break; } }
    }
  }

  // Remaining per-customer allowance after this order, for transparency.
  for (const a of r.applied) {
    const d = discounts.find((x) => x.id === a.discountId)!;
    const pc = d.perCustomer;
    if (pc.maxOrders == null && pc.maxAmountCents == null) continue;
    const u = input.shopper.identityId && input.ledger ? input.ledger.usage[d.id] ?? { orders: 0, amountCents: 0 } : { orders: 0, amountCents: 0 };
    a.remaining = {
      orders: pc.maxOrders != null ? Math.max(0, pc.maxOrders - u.orders - 1) : null,
      amountCents: pc.maxAmountCents != null ? Math.max(0, pc.maxAmountCents - u.amountCents - a.cents) : null,
    };
  }

  // Save-for-later choices: applied declinable offers and currently declined ones.
  // The advertised alternative is a full re-price with the toggle, so it is exactly what the shopper would pay
  // (toggling can change which combination is best).
  const choices: DeclineChoice[] = [];
  for (const c of withChoices ? eligible.filter((x) => x.d.declinable) : []) {
    const isApplied = chosen.ids.includes(c.d.id);
    const wasDeclined = isDeclined(c);
    if (!isApplied && !wasDeclined) continue;
    const nextDeclined = new Set(declined);
    if (wasDeclined) nextDeclined.delete(c.d.id); else nextDeclined.add(c.d.id);
    const alt = priceWith({ ...input, selection: { ...input.selection, declined: [...nextDeclined] } }, false);
    if (wasDeclined && !alt.applied.some((a) => a.discountId === c.d.id)) continue;
    choices.push({ discountId: c.d.id, label: c.d.label, ...sourceOf(c.d, input.shopper, input.profileLabels ?? {}), declined: wasDeclined, totalIfToggled: alt.payCents, currentTotal: r.payCents });
  }

  // Why a code in the cart isn't saving anything, in shopper-safe terms.
  const rejectedCodes: RejectedCode[] = [];
  codes.forEach((code, i) => {
    const id = vouchers[i]?.discountId, d = id ? discounts.find((x) => x.id === id) : undefined, used = eligible.find((c) => c.d.id === id)?.code;
    if (!id || !d || !used) { rejectedCodes.push({ code, reason: "invalid" }); return; }
    if (used !== code) { rejectedCodes.push({ code, reason: "same_offer" }); return; }
    if (chosen.ids.includes(id)) return;
    const reason = diag.get(id), miss = misses.get(id), tags = d.target.type === "costs" ? { tags: d.target.tags } : {};
    if (reason === "min_subtotal" && miss?.missingCents) rejectedCodes.push({ code, reason, missingCents: miss.missingCents });
    else if (reason === "min_qty" && miss?.minQty) rejectedCodes.push({ code, reason, minQty: miss.minQty });
    else if (reason === "no_matching_items" || reason === "other_scenario") rejectedCodes.push({ code, reason });
    else if (reason === "no_cost" || reason === "cost_later") rejectedCodes.push({ code, reason, ...tags });
    else if (reason === "better_offer" || reason === "no_effect") rejectedCodes.push({ code, reason: "better_offer" });
    else if (reason !== "declined") rejectedCodes.push({ code, reason: "invalid" });
  });

  // Offers on costs that are still to come, and what is missing for better ones.
  const waiting: WaitingOffer[] = [], free = (d: DiscountData) => unitPrice(d, 1_000_000) === 0;
  const coming = eligible.filter((c) => chosen.include.has(c) && diag.get(c.d.id) === "cost_later"), ready = coming.filter((c) => c.d.trigger === "automatic");
  for (const c of eligible) {
    if (c.d.trigger !== "automatic" || c.d.target.type !== "costs" || !chosen.include.has(c)) continue;
    const { tags } = c.d.target, miss = misses.get(c.d.id), w = { discountId: c.d.id, label: c.d.label, tags };
    if (ready.includes(c)) waiting.push(w);
    else if (miss && (r.costs.some((x) => onCost(c.d, x.tag) && unitPrice(c.d, x.listCents) < x.cents) || (mayCome(c.d, input.openTags ?? []) && !coming.some((x) => free(x.d) && tags.every((t) => onCost(x.d, t))) && !r.costs.some((x) => onCost(c.d, x.tag))))) {
      waiting.push({ ...w, ...(miss.missingCents ? { missingCents: miss.missingCents } : {}), ...(miss.minQty ? { minQty: miss.minQty } : {}) });
    }
  }

  waiting.sort((a, b) => Number(!!(a.missingCents ?? a.minQty)) - Number(!!(b.missingCents ?? b.minQty)) || (a.missingCents ?? 0) - (b.missingCents ?? 0) || (a.label < b.label ? -1 : 1));

  const result: PricingResult = {
    lines: r.lines, subtotalCents: r.subtotalCents, discountCents: r.subtotalCents - r.totalCents, totalCents: r.totalCents,
    costs: r.costs, costsCents: r.payCents - r.totalCents, payCents: r.payCents,
    applied: r.applied, scenarios, waiting, choiceCodes: relevant.filter((c) => c.code).map((c) => ({ discountId: c.d.id, code: c.code! })), choices, rejectedCodes, pending: r.applied.some((a) => a.pending),
    quote: "", diagnostics: discounts.map((d) => { const by = stopped.get(d.id); return { discountId: d.id, name: d.name, reason: diag.get(d.id) ?? "no_effect", ...(by ? { stoppedBy: by } : {}) }; }), tooMany: !found.complete,
  };
  result.quote = fingerprint(JSON.stringify([result.totalCents, result.lines.map((l) => [l.productId, l.qty, l.lineCents]), result.applied.map((a) => [a.discountId, a.cents]), result.costs.map((c) => [c.tag, c.listCents, c.cents])]));
  checkInvariants(result);
  return result;
}
const listSum = (r: Run): Cents => r.subtotalCents + r.costs.reduce((n, c) => n + c.listCents, 0);

/** The engine refuses to return a wrong price. */
export function checkInvariants(r: Pick<PricingResult, "lines" | "costs" | "subtotalCents" | "totalCents" | "payCents" | "applied">): void {
  const fail = (m: string) => { throw new Error(`pricing invariant violated: ${m}`); };
  const sum = (list: { cents: Cents }[]) => list.reduce((n, x) => n + x.cents, 0);
  let sub = 0, tot = 0, alloc = 0, pay = 0;
  for (const l of r.lines) {
    if (!Number.isInteger(l.lineCents) || l.lineCents < 0) fail("negative or fractional line");
    if (l.lineCents > l.lineListCents) fail("price above list price");
    const a = sum(l.allocations);
    if (a !== l.lineListCents - l.lineCents) fail("allocations don't add up on a line");
    sub += l.lineListCents; tot += l.lineCents; alloc += a;
  }
  for (const c of r.costs) {
    if (!Number.isInteger(c.cents) || c.cents < 0 || c.cents > c.listCents) fail("a cost out of range");
    if (sum(c.allocations) !== c.listCents - c.cents) fail("allocations don't add up on a cost");
    pay += c.cents;
  }
  if (sub !== r.subtotalCents || tot !== r.totalCents || tot + pay !== r.payCents) fail("totals don't add up");
  if (r.totalCents < 0 || r.totalCents > r.subtotalCents) fail("total out of range");
  if (sum(r.applied.filter((a) => a.on === "products")) !== alloc) fail("applied amounts don't match allocations");
  if (sum(r.applied.filter((a) => a.on === "costs")) !== r.costs.reduce((n, c) => n + sum(c.allocations), 0)) fail("applied amounts on costs don't match");
}
