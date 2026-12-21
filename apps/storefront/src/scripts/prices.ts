import { all, api, el, money, offerNote, salePrice, sourceText, until } from "./lib.ts";
import type { Display, LineOffer, OfferRef } from "../lib/types.ts";

interface Price { productId: string; listCents: number; priceCents: number; badge: number | null; appliedFrom: OfferRef | null; endsAt: string | null; pending: boolean; alternatives: LineOffer[]; available: number }

/** Pages are the same for everyone: what this visitor pays, and what is in stock right now, is filled in here. If this fails, the listed prices stay. */
export async function livePrices() {
  const prices = all("[data-os-price]"), boxes = all("[data-os-offers]"), forms = all("form[data-os-add]");
  // Product pages designed before the Offers widget existed: a box under the main price.
  const main = document.querySelector<HTMLElement>(".os-price[data-os-price]");
  if (!boxes.length && main) { const box = el("div", { class: "os-offers", "data-os-offers": main.dataset.osPrice, "data-heading": "Offers", "aria-live": "polite", hidden: true }); main.after(box); boxes.push(box); }
  const ids = [...new Set([...prices.map((e) => e.dataset.osPrice), ...boxes.map((e) => e.dataset.osOffers), ...forms.map((e) => e.dataset.osAdd)].filter((x): x is string => !!x))];
  for (let i = 0; i < ids.length; i += 100) {
    const data = await api<{ display: Display; timezone: string; items: Price[] }>("GET", `/api/shop/prices?ids=${encodeURIComponent(ids.slice(i, i + 100).join(","))}`);
    const byId = new Map(data.items.map((it) => [it.productId, it]));
    for (const e of prices) {
      const it = byId.get(e.dataset.osPrice!);
      if (!it) continue;
      e.replaceChildren(...(it.priceCents < it.listCents ? salePrice(it.priceCents, it.listCents, data.display, it.badge) : [document.createTextNode(money(it.listCents))]));
      if (it.appliedFrom) e.title = `${it.appliedFrom.label} (${sourceText(it.appliedFrom)})`;
      e.classList.toggle("os-has-offer", it.priceCents < it.listCents);
      // Cards: sold out since the page was made, or in stock again.
      const card = e.closest(".os-pc"), note = card?.querySelector(".os-pc-s");
      if (card && it.available <= 0 && !note) e.after(el("div", { class: "os-pc-s" }, "Out of stock"));
      else if (it.available > 0) note?.remove();
    }
    for (const f of forms) {
      const it = byId.get(f.dataset.osAdd!), button = f.querySelector("button"), qty = f.querySelector<HTMLInputElement>('input[name="qty"]');
      if (!it || !button) continue;
      button.dataset.label ||= button.disabled ? "Add to cart" : button.textContent ?? "";
      button.disabled = it.available <= 0;
      button.textContent = it.available <= 0 ? "Out of stock" : button.dataset.label;
      if (qty) qty.max = String(Math.max(1, Math.min(99, it.available)));
    }
    for (const box of boxes) {
      const it = byId.get(box.dataset.osOffers!);
      if (!it) continue;
      const rows: Node[] = [];
      if (it.appliedFrom) rows.push(el("p", { class: "os-offer os-offer--on" }, el("b", {}, it.appliedFrom.label), el("span", {}, money(it.priceCents)), el("small", {}, [`Applied · ${sourceText(it.appliedFrom)}`, until(it.endsAt, data.timezone), it.pending ? "Checked when you place your order" : ""].filter(Boolean).join(" · "))));
      if (data.display.showAlternatives) for (const o of it.alternatives) rows.push(el("p", { class: "os-offer" }, el("b", {}, o.label), el("span", {}, money(o.unitCents)), el("small", {}, [sourceText(o), offerNote(o), until(o.endsAt, data.timezone)].filter(Boolean).join(" · "))));
      if (!rows.length) continue;
      box.replaceChildren(el("p", { class: "os-offers-h" }, box.dataset.heading || "Offers"), ...rows);
      box.hidden = false;
    }
  }
}
