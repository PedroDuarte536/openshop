// The checkout: which steps there are, what each asks, whether it is answered, and what the order costs. Everything is
// worked out again from the cart and the answers each time, so there is no state that could be out of date.
import { createHash } from "node:crypto";
import { checkValues, valueText, type CoreStep, type Field, type FieldIssue, type SimpleField, type Values } from "@openshop/addons";
import type { Charge, Step as StepView } from "@openshop/storefront/types";
import type { Account } from "../accounts.ts";
import { OrderError, placeOrder } from "../orders.ts";
import { costsNow, rememberOrdered } from "../costs.ts";
import { chargesAfter, costInputs, priceItems, type CartQuote, type PricingService } from "../pricing-service.ts";
import { getSettings } from "../settings.ts";
import type { Address, CartSelection, Db, Order, OrderAnswer, OrderCharge, ShopSettings } from "../types.ts";
import type { AddonAnswer, Asked, CheckoutAddons, CheckoutNow, StepAnswer } from "./addons.ts";
import { COUNTRIES, countryName, needsPostcode } from "./countries.ts";

export type Answers = Record<string, Record<string, unknown>>;
type Item = { productId: string; qty: number };
type Fields = (SimpleField & { autocomplete?: string })[];
export interface CheckoutInput {
  items: Item[]; codes?: string[]; selection?: CartSelection | null; answers: Answers; account: Account | null;
  /** Orders from other systems may have the address as one text, while no addon has to work with it. */
  addressText?: string;
  /** Orders from other systems: a step that requires nothing doesn't have to be mentioned. Shoppers have to see it. */
  unseen?: boolean;
  placing?: boolean;
}
interface Step { id: string; title: string; text: string | null; fields: Fields; error: string | null; data?: unknown; component: boolean; addon?: { answer: AddonAnswer; step: StepAnswer }; core: CoreStep | null }
export interface Evaluated {
  q: CartQuote; steps: StepView[]; /** As the addons ask them, before offers. */ charges: OrderCharge[]; payCents: number; quote: string; ready: boolean; problem: string | null;
  contact: { name: string; email: string; phone?: string } | null; delivery: Address | null; addressText: string | null;
  answers: OrderAnswer[]; withoutAddons: string[];
}

const text = (key: string, title: string, over: Partial<SimpleField & { autocomplete: string }> = {}) => ({ key, title, help: null, required: true, type: "text" as const, maxLength: 200, ...over });
/**
 * What the checkout's own steps ask. A signed-in customer's email is that of their account. `given`: what is known so far
 * (some countries have no postcodes).
 */
export function coreFields(step: CoreStep, settings: Pick<ShopSettings, "checkout">, account: Account | null, given: unknown = null): Fields {
  if (step === "contact") return [text("name", "Full name", { autocomplete: "name" }), ...(account ? [] : [text("email", "Email", { type: "email", maxLength: 254, autocomplete: "email" })]), text("phone", "Phone", { required: false, maxLength: 40, autocomplete: "tel" })];
  const only = settings.checkout.countries, countries = only.length ? COUNTRIES.filter((c) => only.includes(c)) : COUNTRIES;
  return [
    text("country", "Country", { type: "choice", options: countries.map((c) => ({ value: c, label: countryName(c) })), autocomplete: "country", ...(countries.length === 1 ? { default: countries[0] } : {}) }),
    text("line1", "Address", { autocomplete: "address-line1" }), text("line2", "Flat, floor, company", { required: false, autocomplete: "address-line2" }),
    text("postcode", "Postcode", { required: needsPostcode(String((given as { country?: unknown } | null)?.country ?? "")), maxLength: 20, autocomplete: "postal-code" }), text("city", "Town or city", { maxLength: 120, autocomplete: "address-level2" }),
  ];
}
export const addressLines = (a: Address) => [a.line1, a.line2, [a.postcode, a.city].filter(Boolean).join(" "), countryName(a.country)].filter((l): l is string => !!l);

/** Answers that no longer fit what a step asks are asked again. Fields the step doesn't have any more are left out. */
const current = (fields: Field[], raw: Record<string, unknown> | undefined) => checkValues(fields, Object.fromEntries(Object.entries(raw ?? {}).filter(([k]) => fields.some((f) => f.key === k))));

export function createCheckout({ db, pricing, addons }: { db: Db; pricing: PricingService; addons: CheckoutAddons }) {
  async function evaluate(i: CheckoutInput): Promise<Evaluated> {
    const settings = await getSettings(db), { account } = i;
    const core = (id: CoreStep) => { const fields = coreFields(id, settings, account, i.answers[id]), answered = i.answers[id] !== undefined; return { fields, answered, ...(answered ? checkValues(fields, i.answers[id]) : { values: {}, issues: [] as FieldIssue[] }) }; };
    const contactStep = core("contact"), addressStep = core("address");
    const contactOf = (c: { values: Values }, ok: boolean) => (ok ? { name: String(c.values.name), email: account ? account.customer.email : String(c.values.email), ...(c.values.phone ? { phone: String(c.values.phone) } : {}) } : null);
    const addressOf = (v: Values, ok: boolean) => (ok ? (v as unknown as Address) : null);
    let contact = contactOf(contactStep, contactStep.answered && !contactStep.issues.length), delivery = addressOf(addressStep.values, addressStep.answered && !addressStep.issues.length);

    const open = (await costsNow(db)).map((c) => c.tag), chargesOf = (a: Asked) => a.answers.flatMap((x) => x.charges);
    const priced = async (charges: OrderCharge[], openTags = open) => priceItems(db, pricing, { items: i.items, codes: i.codes, selection: i.selection ?? null, account, email: contact?.email ?? null, fresh: i.placing, costs: await costInputs(db, charges), openTags });
    const askAddons = (q: CartQuote) => addons.ask(nowFor(q), i.placing);
    const nowFor = (q: CartQuote): CheckoutNow => ({
      items: q.result.lines.map((l) => { const product = q.products.get(l.productId)!; return { product, qty: l.qty, unitCents: Math.round(l.lineCents / l.qty), totalCents: l.lineCents, components: (product.bundle?.components ?? []).map((c) => ({ product: q.components.get(c.productId)!, qty: c.qty })).filter((c) => c.product) }; }),
      subtotalCents: q.result.subtotalCents, discountCents: q.result.discountCents, productsCents: q.result.totalCents, currency: settings.currency,
      signedIn: !!account, delivery, contact, answers: (id) => Object.fromEntries(Object.entries(i.answers).filter(([k]) => k.startsWith(`${id}:`)).map(([k, v]) => [k.slice(id.length + 1), v])),
    });
    const products = (x: CartQuote) => JSON.stringify([x.result.totalCents, x.result.lines.map((l) => l.lineCents)]);
    let q = await priced([]), asked = await askAddons(q), told = products(q);
    // A step that takes the place of one of ours hands over what ours would have asked, and that can change the rest:
    // an email decides which offers apply, an address what delivery costs.
    const provided = (id: CoreStep) => { for (const a of asked.answers) for (const s of a.steps) if (s.def.replaces === id && !s.skip) return { step: s, r: s.provides ? checkValues(coreFields(id, settings, account, s.provides), s.provides) : null }; return null; };
    // And what addons charge can decide which offers are used, which changes what the products cost.
    for (let round = 0; round < 4; round++) {
      const c = provided("contact"), d = provided("address"), before = JSON.stringify([contact, delivery]);
      if (c) contact = contactOf(c.r ?? { values: {} }, !!c.r && !c.r.issues.length);
      if (d) delivery = addressOf(d.r?.values ?? {}, !!d.r && !d.r.issues.length);
      const same = JSON.stringify([contact, delivery]) === before;
      if (!same || chargesOf(asked).length) q = await priced(chargesOf(asked));
      if ((same && products(q) === told) || round === 3) break;
      told = products(q);
      asked = await askAddons(q);
    }

    // ---- the steps, in order
    const plain = (id: CoreStep, title: string): Step => ({ id, title, text: null, fields: (id === "contact" ? contactStep : addressStep).fields, error: null, component: false, core: id });
    const steps: Step[] = [plain("contact", "Your details"), plain("address", "Delivery address")];
    const all = asked.answers.flatMap((answer) => answer.steps.filter((s) => !s.skip).map((step): { step: Step; after: string; replaces?: CoreStep } => ({
      step: { id: `${answer.addon.id}:${step.def.id}`, title: step.def.title, text: step.text, fields: step.fields as Fields, error: step.error, ...(step.data !== undefined ? { data: step.data } : {}), component: !!step.def.component, addon: { answer, step }, core: null },
      after: step.def.after && /^(start|contact|address)$/.test(step.def.after) ? step.def.after : step.def.after ? (step.def.after.includes(":") ? step.def.after : `${answer.addon.id}:${step.def.after}`) : "address",
      ...(step.def.replaces ? { replaces: step.def.replaces } : {}),
    })));
    for (const x of all) if (x.replaces) { const at = steps.findIndex((s) => s.id === x.replaces); if (at >= 0) { x.step.core = x.replaces; steps[at] = x.step; } else steps.push(x.step); }
    for (const x of all.filter((y) => !y.replaces)) {
      // After the step it names and whatever already came after that one.
      let at = x.after === "start" ? 0 : steps.findIndex((s) => s.id === x.after || s.core === x.after) + 1;
      if (at === 0 && x.after !== "start") at = steps.length;
      while (at < steps.length && !steps[at].core) at++;
      steps.splice(at, 0, x.step);
    }

    // A signed-in customer finds what we know; nothing counts as answered before they have seen it.
    const [last] = account && !i.answers.address ? await db.orders.find({ customerId: account.customer.id }, { sort: { createdAt: -1 }, limit: 1 }) : [];
    const prefillOf = (id: CoreStep): Values => (!account ? {} : id === "contact" ? { name: account.customer.name } : { ...(last?.delivery ?? {}) });
    const views = steps.map((s): StepView => {
      const raw = i.answers[s.id], answered = raw !== undefined;
      if (!s.addon) {
        const c = s.id === "contact" ? contactStep : addressStep, textOnly = s.id === "address" && !answered && !!i.addressText && !asked.answers.length;
        const done = textOnly || (answered && !c.issues.length), prefill = answered ? raw : prefillOf(s.id as CoreStep);
        const summary = !done ? [] : s.id === "contact" ? [{ label: "Name", value: contact!.name }, { label: "Email", value: contact!.email }, ...(contact!.phone ? [{ label: "Phone", value: contact!.phone }] : [])]
          : textOnly ? [{ label: "Address", value: i.addressText! }] : [{ label: "Address", value: addressLines(delivery!).join("\n") }];
        return { id: s.id, title: s.title, text: null, fields: s.fields as StepView["fields"], values: prefill, done, summary, error: null, component: false };
      }
      const asks = s.fields.length > 0 || s.component, r = current(s.fields, raw), given = s.core ? provided(s.core)?.r : null;
      const done = !s.error && (!asks || ((answered || !!i.unseen) && !r.issues.length)) && (!s.core || (!!given && !given.issues.length));
      const again = answered && !done && !s.error ? "Something changed. Please check this again." : null;
      return {
        id: s.id, title: s.title, text: s.text, fields: s.fields as StepView["fields"], values: s.fields.length ? r.values : raw ?? {}, done, error: s.error ?? again, component: s.component, ...(s.data !== undefined ? { data: s.data } : {}),
        summary: done ? s.fields.map((f) => ({ label: f.title, value: valueText(f, r.values[f.key]) })).filter((x) => x.value) : [],
      };
    });

    const charges = chargesOf(asked);
    const stopped = asked.missing.filter((a) => settings.checkout.unavailable[a.id] !== "skip"), ready = q.result.lines.length > 0 && !stopped.length && views.every((s) => s.done);
    // Nothing more is coming: an offer for something that isn't there can say so now.
    if (ready && (q.result.waiting.length || q.result.rejectedCodes.length)) q = await priced(charges, []);
    // A choice with a price shows what it would cost with the offers on it.
    if (!i.placing) for (const o of views.flatMap((v) => (v.done ? [] : v.fields)).concat(views.flatMap((v) => (v.done ? v.fields : []))).flatMap((f) => f.options ?? [])) {
      if (!o.charge || !o.cents || !q.discounts.some((d) => d.target.type === "costs")) continue;
      const [kind, option] = o.charge.split("."), r = (await priced([{ addonId: "", kind, ...(option ? { option } : {}), label: o.label, amount: o.cents / 100 }, ...charges.filter((c) => c.kind !== kind)])).result.costs[0];
      if (r.cents < r.listCents) o.nowCents = r.cents;
    }
    return {
      q, steps: views, charges, payCents: q.result.payCents, quote: quoteOf(q.result.quote, charges), contact, delivery, addressText: i.addressText ?? null, ready,
      problem: stopped.length ? "We can't work out everything for your order right now. Please try again in a few minutes." : null,
      answers: steps.flatMap((s, n): OrderAnswer[] => (s.addon && i.answers[s.id] !== undefined ? [{ addonId: s.addon.answer.addon.id, step: s.addon.step.def.id, title: s.title, values: views[n].values, items: views[n].summary }] : [])),
      withoutAddons: asked.missing.filter((a) => !stopped.includes(a)).map((a) => a.id),
    };
  }

  /** Checks what was typed in a step. Returns the answers to keep. */
  async function answer(i: CheckoutInput, stepId: string, raw: unknown): Promise<{ answers: Answers; issues: FieldIssue[] }> {
    const settings = await getSettings(db), given = (raw ?? {}) as Record<string, unknown>;
    if (stepId === "contact" || stepId === "address") {
      const r = checkValues(coreFields(stepId, settings, i.account, given), given);
      return { answers: { ...i.answers, [stepId]: r.values }, issues: r.issues };
    }
    const e = await evaluate(i), step = e.steps.find((s) => s.id === stepId);
    if (!step) throw new OrderError("This step isn't part of the checkout any more.", 409, "step_gone");
    if (!step.fields.length) {
      // Its own component decides what it keeps; the addon checks it.
      if (JSON.stringify(given).length > 10_000) throw new OrderError("That is too much to keep.", 400);
      return { answers: { ...i.answers, [stepId]: given }, issues: [] };
    }
    const r = checkValues(step.fields as Field[], given);
    return { answers: { ...i.answers, [stepId]: r.values }, issues: r.issues };
  }

  /**
   * Places the order if everything is answered and costs what the shopper was shown. `expected`: the quote they agreed
   * to; null (orders from other systems) accepts whatever it costs now.
   */
  async function place(i: CheckoutInput, expected: string | null, cartId: string | null, tries = 5): Promise<Order> {
    const e = await evaluate({ ...i, placing: true });
    if (e.problem) throw new OrderError(e.problem, 503, "checkout_unavailable");
    if (!e.ready && e.q.result.lines.length) {
      const missing = e.steps.filter((s) => !s.done);
      throw new OrderError(missing[0].error && missing.length === 1 ? missing[0].error : `Please complete: ${missing.map((s) => s.title).join(", ")}.`, 409, "checkout_incomplete");
    }
    if (expected !== null && expected !== e.quote) throw changedError(e);
    try {
      const order = await placeOrder(db, pricing, i.items, { name: e.contact?.name ?? "", email: e.contact?.email ?? "", address: e.delivery ? addressLines(e.delivery).join("\n") : e.addressText ?? "", ...(e.contact?.phone ? { phone: e.contact.phone } : {}) }, {
        codes: i.codes, selection: i.selection, account: i.account, cartId, expectedQuote: e.q.result.quote,
        extra: { ...(e.delivery ? { delivery: e.delivery } : {}), charges: e.charges, answers: e.answers, withoutAddons: e.withoutAddons },
      });
      if (order.charges) await rememberOrdered(db, order.charges).catch((x) => console.error("the list of costs wasn't updated", x));
      return order;
    } catch (x) {
      if (!(x instanceof OrderError) || x.code !== "prices_changed") throw x;
      // Between working it out and placing it, someone else took the last use of an offer.
      if (expected === null && tries > 1) return place(i, null, cartId, tries - 1);
      throw changedError(await evaluate(i));
    }
  }
  return { evaluate, answer, place, any: addons.any };
}
export type Checkout = ReturnType<typeof createCheckout>;

function changedError(e: Evaluated): OrderError {
  const r = e.q.result, err = new OrderError("Your total has changed since you last saw it. Please check it and order again.", 409, "prices_changed");
  err.details = { quote: e.quote, total: e.payCents / 100, subtotal: r.subtotalCents / 100, discounts: r.applied.map((a) => ({ label: a.label, amount: a.cents / 100, ...(a.code ? { code: a.code } : {}) })), charges: chargesAfter(e.charges, r).map((c) => ({ kind: c.kind, label: c.label, amount: c.amount })) };
  return err;
}
/** What the shopper agrees to: the price of everything, with every charge. */
export const quoteOf = (products: string, charges: OrderCharge[]) => (charges.length ? createHash("sha256").update(JSON.stringify([products, charges])).digest("base64url").slice(0, 22) : products);
export const publicCharges = (list: OrderCharge[]): Charge[] => list.map((c) => ({ kind: c.kind, ...(c.option ? { option: c.option } : {}), label: c.label, cents: Math.round(c.amount * 100), ...(c.discounts ? { listCents: Math.round((c.listAmount ?? c.amount) * 100), offers: c.discounts.map((d) => ({ label: d.label, ...(d.code ? { code: d.code } : {}) })) } : {}) }));
