import type { Cart, Display, LineOffer, OfferRef } from "../lib/types.ts";

export const currency = document.querySelector('meta[name="os-currency"]')?.getAttribute("content") || "€";
export const money = (cents: number) => `${cents < 0 ? "−" : ""}${currency}${(Math.abs(cents) / 100).toFixed(2)}`;

/** An error the server explained: `body` is its whole answer. */
export class ApiError extends Error {
  status: number; body: any;
  constructor(message: string, status: number, body: any) { super(message); this.status = status; this.body = body; }
}
export async function api<T = any>(method: string, url: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { method, credentials: "same-origin", cache: "no-store", headers: body === undefined ? { accept: "application/json" } : { accept: "application/json", "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch { throw new ApiError("The shop can't be reached. Please check your connection and try again.", 0, null); }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(data?.error || "Something went wrong. Please try again.", res.status, data);
  return data;
}

// The page is made with createElement and text only: the browser refuses anything that turns text into markup
// (Trusted Types in the page's Content-Security-Policy).
export function el(tag: string, attrs: Record<string, string | boolean | undefined> = {}, ...children: (Node | string | null | undefined | false)[]): HTMLElement {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    if (k === "class") e.className = String(v); else e.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) e.append(c);
  return e;
}
export const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];

const SOURCE: Record<string, string> = {
  shop: "Shop-wide offer", product: "Offer on this product", category: "Category offer",
  customer: "Your personal price", profile: "Member price", code: "Discount code", cost: "Offer on this cost", members: "For signed-in customers",
};
export const sourceText = (o: OfferRef) => o.sourceLabel || SOURCE[o.source] || "Offer";

/** Why a code in the cart isn't used, or not yet. */
export function codeMessage(c: Cart["rejectedCodes"][number]): string {
  switch (c.reason) {
    case "min_subtotal": return `Add ${money(c.missingCents!)} more to use code ${c.code}.`;
    case "min_qty": return `Buy at least ${c.minQty} eligible items to use code ${c.code}.`;
    case "no_matching_items": return `Code ${c.code} doesn't apply to the items in your cart.`;
    case "other_scenario": return `Code ${c.code} can't be combined with the offers you use now. Choose above which to use.`;
    case "better_offer": return `Your prices are already better than code ${c.code} gives.`;
    case "same_offer": return `Code ${c.code} is for an offer that another of your codes already uses.`;
    case "cost_later": return `Code ${c.code} is for ${c.for}. You'll see it in the checkout.`;
    case "no_cost": return `Code ${c.code} is for ${c.for}, and there is none on this order.`;
    default: return "This code isn't valid.";
  }
}
export const waitingText = (w: Cart["waiting"][number]) => (w.missingCents ? `Add ${money(w.missingCents)} more for: ${w.label}` : w.minQty ? `With ${w.minQty} or more items: ${w.label}` : `In the checkout: ${w.label}`);

/** "Until 31 Dec, 23:59 (Lisbon time)": the end is exclusive, so the last minute is shown, in the shop's time zone. */
export function until(iso: string | null, tz: string): string {
  if (!iso) return "";
  try {
    const f = new Intl.DateTimeFormat(undefined, { timeZone: tz, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    return `Until ${f.format(new Date(Date.parse(iso) - 60_000))} (${tz.split("/").pop()?.replace(/_/g, " ")} time)`;
  } catch { return ""; }
}
export function offerNote(o: LineOffer): string {
  if (o.status === "condition" && o.condition?.minSubtotalCents) return `On orders from ${money(o.condition.minSubtotalCents)}`;
  if (o.status === "condition" && o.condition?.minQty) return `When you buy ${o.condition.minQty} or more`;
  return { better_offer_applied: "Also applies; your best price is used", declined: "Saved for later", not_in_scenario: "Not used with your current choice" }[o.status] ?? "";
}
/** The new price, the original struck through, and a badge (each can be turned off by the shop). */
export function salePrice(now: number, list: number, display: Display, badge: number | null): Node[] {
  const parts: Node[] = [el("span", { class: "os-now" }, money(now))];
  if (display.showOriginalPrice) parts.push(document.createTextNode(" "), el("s", { class: "os-was" }, el("span", { class: "os-sr" }, "Original price "), money(list)));
  if (display.showBadge && badge) parts.push(document.createTextNode(" "), el("span", { class: "os-badge" }, `−${badge}%`));
  return parts;
}

/** The number next to the cart links. Kept for the tab, so that it doesn't blink on every page. */
export function showCount(n: number) {
  try { sessionStorage.setItem("os-cart", String(n)); } catch { /* storage can be switched off */ }
  for (const e of all("[data-os-cart-count]")) { e.textContent = String(n); e.hidden = !n; e.setAttribute("aria-label", `${n} in your cart`); }
}
