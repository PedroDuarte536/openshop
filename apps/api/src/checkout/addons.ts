// Asks addons what their steps in the checkout ask and what they add to the total. An addon is told the checkout as it
// is now and answers with everything it wants from it: it keeps nothing in between, so going back, changing the cart or
// having the checkout open twice can't confuse it.
import { createHash } from "node:crypto";
import { parseFields, type AddonStep, type Field } from "@openshop/addons";
import { addonValuesOf, productAddonFields } from "../catalogue/addon-values.ts";
import { CONFIG } from "../config.ts";
import { OPTION } from "../costs.ts";
import type { Addon } from "../addons/types.ts";
import type { Addons } from "../addons/service.ts";
import type { Address, Db, OrderCharge, Product } from "../types.ts";

const C = CONFIG.checkout;
/** The checkout as every addon gets it, before what it may see is taken out. */
export interface CheckoutNow {
  items: { product: Product; qty: number; unitCents: number; totalCents: number; components: { product: Product; qty: number }[] }[];
  subtotalCents: number; discountCents: number; productsCents: number; currency: string;
  signedIn: boolean; delivery: Address | null; contact: { name: string; email: string; phone?: string } | null;
  /** What was answered in the steps of the addon, by the addon's own step id. */
  answers: (addonId: string) => Record<string, Record<string, unknown>>;
}
export interface StepAnswer { def: AddonStep; skip: boolean; text: string | null; fields: Field[]; error: string | null; data: unknown; provides: Record<string, unknown> | null }
export interface AddonAnswer { addon: Addon; steps: StepAnswer[]; charges: OrderCharge[] }
export interface Asked { answers: AddonAnswer[]; missing: Addon[] }

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** What an addon is told: the cart and where it goes with carts.read, and who it is for only with customers.read. */
function inputFor(a: Addon, now: CheckoutNow, defs: ReturnType<typeof productAddonFields>, placing: boolean) {
  const may = a.manifest.capabilities?.data ?? [], cart = may.includes("carts.read"), person = may.includes("customers.read");
  const own = defs.filter((d) => d.addon === a.id);
  const item = (p: Product, qty: number) => ({ productId: p.id, sku: p.sku ?? null, name: p.name, categoryId: p.categoryId ?? null, qty, values: addonValuesOf(own, p)[a.id] ?? {} });
  return {
    currency: now.currency, signedIn: now.signedIn, placing, values: now.answers(a.id),
    ...(cart ? {
      items: now.items.map((i) => ({ ...item(i.product, i.qty), unitCents: i.unitCents, totalCents: i.totalCents, components: i.components.map((c) => item(c.product, c.qty)) })),
      subtotalCents: now.subtotalCents, discountCents: now.discountCents, productsCents: now.productsCents,
      delivery: now.delivery && (person ? now.delivery : { country: now.delivery.country, postcode: now.delivery.postcode ?? null, city: now.delivery.city }),
    } : {}),
    ...(person ? { contact: now.contact } : {}),
  };
}

/** Reads an addon's answer. Anything that isn't as agreed is the addon's mistake, and said so in its log. */
export function readAnswer(a: Pick<Addon, "id" | "manifest">, raw: unknown): Omit<AddonAnswer, "addon"> {
  const bad = (what: string): never => { throw new Error(`checkout() answered something that isn't possible: ${what}`); };
  const only = (o: Record<string, unknown>, keys: string[], at: string) => { for (const k of Object.keys(o)) if (!keys.includes(k)) bad(`${at} has "${k}", which isn't known`); };
  const text = (v: unknown, at: string, max: number): string | null => (v === undefined || v === null ? null : typeof v === "string" && v.length <= max ? v.trim() || null : bad(`${at} must be a text of at most ${max} characters`));
  if (raw !== null && raw !== undefined && !isObject(raw)) bad("it must be an object with steps and charges");
  const o = (raw ?? {}) as Record<string, unknown>;
  only(o, ["steps", "charges"], "the answer");
  const defs = a.manifest.checkout?.steps ?? [], given = o.steps === undefined ? {} : isObject(o.steps) ? o.steps : bad("steps must be an object, by step id");
  for (const id of Object.keys(given)) if (!defs.some((d) => d.id === id)) bad(`the manifest has no step "${id}"`);
  const steps = defs.map((def): StepAnswer => {
    const s = given[def.id];
    if (s === undefined || s === null || (isObject(s) && s.skip === true)) return { def, skip: true, text: null, fields: [], error: null, data: undefined, provides: null };
    const at = `steps.${def.id}`;
    if (!isObject(s)) return bad(`${at} must be an object`);
    only(s, ["skip", "text", "form", "error", "data", "provides"], at);
    const form = s.form === undefined || s.form === null ? null : parseFields(isObject(s.form) ? { type: "object", ...s.form } : s.form, `${at}.form`);
    if (form?.issues.length) bad(`${form.issues[0].path} ${form.issues[0].message}`);
    if (form && form.fields.length > C.maxStepFields) bad(`${at}.form has more than ${C.maxStepFields} fields`);
    if (s.data !== undefined && JSON.stringify(s.data).length > 200_000) bad(`${at}.data is too big`);
    if (s.provides !== undefined && s.provides !== null && !isObject(s.provides)) bad(`${at}.provides must be an object`);
    return { def, skip: false, text: text(s.text, `${at}.text`, 2000), fields: form?.fields ?? [], error: text(s.error, `${at}.error`, 500), data: s.data, provides: (s.provides as Record<string, unknown>) ?? null };
  });
  const kinds = a.manifest.checkout?.charges ?? [], list = o.charges === undefined || o.charges === null ? [] : Array.isArray(o.charges) && o.charges.length <= C.maxCharges ? o.charges : bad(`charges must be a list of at most ${C.maxCharges}`);
  const charges = list.map((c, i): OrderCharge => {
    const at = `charges.${i}`;
    if (!isObject(c)) return bad(`${at} must be an object`);
    only(c, ["kind", "option", "label", "cents"], at);
    const kind = kinds.find((k) => k.kind === c.kind) ?? bad(`the manifest has no charge of the kind ${JSON.stringify(c.kind)}`);
    if (!Number.isSafeInteger(c.cents) || (c.cents as number) < 0 || (c.cents as number) > C.maxChargeCents) bad(`${at}.cents must be a whole number, 0 or more`);
    if (c.option !== undefined && (typeof c.option !== "string" || !OPTION.test(c.option))) return bad(`${at}.option must be lower-case letters, digits and dashes, for example "express"`);
    return { addonId: a.id, kind: kind.kind, ...(c.option !== undefined ? { option: c.option } : {}), label: text(c.label, `${at}.label`, 120) ?? kind.title, amount: (c.cents as number) / 100 };
  });
  return { steps, charges };
}

export function createCheckoutAddons(db: Db, addons: Pick<Addons, "inCheckout" | "askCheckout" | "writeLog">) {
  const known = new Map<string, { at: number; answer: Omit<AddonAnswer, "addon"> }>();
  const remember = (key: string, answer: Omit<AddonAnswer, "addon">) => { known.delete(key); known.set(key, { at: Date.now(), answer }); while (known.size > 1000) known.delete(known.keys().next().value!); };

  /**
   * `placing`: the order is being placed, so everything is asked again. If an addon doesn't answer, what it said about
   * exactly the same checkout a few minutes ago still counts: the shopper may have seen it already.
   */
  async function ask(now: CheckoutNow, placing = false): Promise<Asked> {
    const list = await addons.inCheckout();
    if (!list.length) return { answers: [], missing: [] };
    const defs = productAddonFields(list.map((x) => x.addon));
    const results = await Promise.all(list.map(async ({ addon, ready }) => {
      const input = inputFor(addon, now, defs, placing), settings = (await db.addonState.get(addon.id))?.version ?? 0;
      const key = createHash("sha256").update(JSON.stringify([addon.id, addon.fingerprint, settings, addon.checkoutVersion ?? 0, { ...input, placing: false }])).digest("base64url");
      const hit = known.get(key);
      if (hit && !placing && ready && Date.now() - hit.at < C.reuseMs) return { addon, ...hit.answer };
      try {
        if (!ready) throw new Error("it isn't running");
        const answer = readAnswer(addon, await addons.askCheckout(addon, input));
        remember(key, answer);
        return { addon, ...answer };
      } catch (e) {
        if (ready) await addons.writeLog(addon.id, "error", `It couldn't answer in the checkout: ${(e as Error).message}`);
        if (hit && Date.now() - hit.at < C.lastAnswerMs) return { addon, ...hit.answer };
        return addon;
      }
    }));
    return { answers: results.filter((r): r is AddonAnswer => "steps" in r && "charges" in r), missing: results.filter((r): r is Addon => !("steps" in r && "charges" in r)) };
  }
  return { ask, any: async () => (await addons.inCheckout()).length > 0 };
}
export type CheckoutAddons = ReturnType<typeof createCheckoutAddons>;

/** For the owner: which addons take part, and with what. */
export async function describeAddons(db: Db) {
  return (await db.addons.find({ enabled: true }, { sort: { installedAt: 1 } })).filter((a) => a.manifest.checkout)
    .map((a) => ({ id: a.id, name: a.manifest.name, steps: (a.manifest.checkout?.steps ?? []).map((s) => ({ id: s.id, title: s.title, replaces: s.replaces ?? null })), charges: a.manifest.checkout?.charges ?? [] }));
}
