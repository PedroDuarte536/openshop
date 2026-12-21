import { all, api, el, money } from "./lib.ts";

const PRODUCT_HREF = /^\/shop\/product\/[A-Za-z0-9_-]{1,64}$/;
const IMAGE_SRC = /^(\/uploads\/[A-Za-z0-9._-]+|https:\/\/[^\s"'()<>\\]+)$/;
const SLUG = /^[a-z0-9-]{1,80}$/;

/** Filters and sorting apply as soon as they change (the Apply buttons stay for visitors without JavaScript). */
export function liveFilters() {
  for (const form of all("form[data-os-filters], form[data-os-sort]") as HTMLFormElement[]) {
    for (const b of form.querySelectorAll<HTMLElement>(".os-apply")) b.hidden = true;
    form.addEventListener("change", () => form.requestSubmit());
    // Empty boxes don't belong in the address.
    form.addEventListener("submit", () => { const empty = [...form.querySelectorAll("input")].filter((i) => !i.value); for (const i of empty) i.disabled = true; setTimeout(() => { for (const i of empty) i.disabled = false; }); });
  }
}

/**
 * Results sorted or filtered by price: the page has the listed prices (it is the same for everyone). The order and the
 * matches by the visitor's own prices come from the API, and replace the results.
 */
export async function personalResults() {
  const box = document.querySelector<HTMLElement>("[data-os-search]");
  if (!box) return;
  const data = await api("GET", `/api/shop/search?${box.dataset.osSearch}`);
  const parts: Node[] = [];
  if (data.corrected) parts.push(el("p", { class: "os-corrected" }, "Showing results for ", el("b", {}, String(data.corrected))));
  if (data.items.length) {
    parts.push(el("div", { class: `os-pg os-pg-${box.dataset.osCols || "3"}`, "data-os-results": true }, ...data.items.map(card)));
    if (data.pages > 1) {
      const url = new URL(location.href);
      const at = (n: number) => { url.searchParams.set("page", String(n)); return `${url.pathname}${url.search}`; };
      parts.push(el("nav", { class: "os-pager", "aria-label": "Pages" }, ...Array.from({ length: data.pages }, (_, i) => i + 1).map((n) => (n === data.page ? el("span", { "aria-current": "page" }, String(n)) : el("a", { href: at(n) }, String(n))))));
    }
  } else parts.push(el("p", { class: "os-note" }, "No products match at your prices. Try a wider price range or fewer filters."));
  box.className = box.className.replace(/\bos-note\b/, "os-pgw");
  box.replaceChildren(...parts);
  for (const c of all("[data-os-count]")) c.textContent = `${data.total} ${data.total === 1 ? "product" : "products"}`;
}
/** A product card, like the page has them. Its price is filled in with the others. */
function card(it: any): HTMLElement {
  const href = typeof it.href === "string" && PRODUCT_HREF.test(it.href) ? it.href : undefined;
  const img = typeof it.image === "string" && IMAGE_SRC.test(it.image) ? el("img", { src: it.image, alt: String(it.name), loading: "lazy", decoding: "async" }) : el("div", { class: "os-art os-art--plain" });
  return el(href ? "a" : "div", { class: "os-pc", href },
    el("div", { class: "os-pc-img" }, img),
    el("div", {}, el("div", { class: "os-pc-n" }, String(it.name)), el("div", { class: "os-pc-p", "data-os-price": String(it.id) }, money(it.listCents)), it.soldOut ? el("div", { class: "os-pc-s" }, "Out of stock") : null));
}

/**
 * Search boxes suggest products and categories while the visitor types (an ARIA combobox: arrows move, Enter opens,
 * Escape closes). Without JavaScript, or if anything fails, the box is a plain search form.
 */
export function suggestions() {
  (all("form.os-search") as HTMLFormElement[]).forEach((form, n) => {
    const input = form.querySelector<HTMLInputElement>('input[name="q"]');
    if (!input) return;
    const id = `os-sug-${n + 1}`, list = el("div", { class: "os-sug", id, role: "listbox", "aria-label": "Suggestions" });
    list.hidden = true;
    form.classList.add("os-search--sug");
    form.append(list);
    Object.entries({ role: "combobox", "aria-autocomplete": "list", "aria-expanded": "false", "aria-controls": id, autocomplete: "off" }).forEach(([k, v]) => input.setAttribute(k, v));
    let options: HTMLAnchorElement[] = [], active = -1, timer = 0, seq = 0, pending: AbortController | null = null;
    const close = () => { list.hidden = true; input.setAttribute("aria-expanded", "false"); input.removeAttribute("aria-activedescendant"); active = -1; };
    const select = (i: number) => {
      active = i;
      options.forEach((o, k) => o.setAttribute("aria-selected", String(k === i)));
      if (i >= 0) { input.setAttribute("aria-activedescendant", options[i].id); options[i].scrollIntoView({ block: "nearest" }); } else input.removeAttribute("aria-activedescendant");
    };
    const option = (href: string, ...children: (Node | string | null)[]) => { const o = el("a", { class: "os-sug-o", role: "option", id: `${id}-${options.length}`, href, tabindex: "-1", "aria-selected": "false" }, ...children) as HTMLAnchorElement; options.push(o); return o; };
    const show = (data: any, q: string) => {
      options = [];
      const groups: HTMLElement[] = [];
      // A corrected typo: say so, and name the corrected words (links keep what was typed; the search corrects it too).
      const words = typeof data.corrected === "string" && data.corrected ? data.corrected : q;
      if (words !== q) groups.push(el("p", { class: "os-sug-c" }, "Showing results for ", el("b", {}, words)));
      const group = (title: string, items: HTMLElement[]) => { if (items.length) groups.push(el("div", { role: "group", "aria-label": title }, el("div", { class: "os-sug-h", "aria-hidden": "true" }, title), ...items)); return items.length; };
      const found = group("Products", (data.products ?? []).filter((p: any) => typeof p.href === "string" && PRODUCT_HREF.test(p.href))
        .map((p: any) => option(p.href, typeof p.image === "string" && IMAGE_SRC.test(p.image) ? el("img", { src: p.image, alt: "", loading: "lazy" }) : el("span", { class: "os-sug-i" }), el("span", {}, String(p.name)))));
      group("Categories", (data.categories ?? []).filter((c: any) => typeof c.slug === "string" && SLUG.test(c.slug))
        .map((c: any) => option(`/search?${new URLSearchParams({ q, category: c.slug })}`, el("span", {}, `“${words}” in `, el("b", {}, String(c.name))), el("small", {}, String(c.count)))));
      groups.push(option(`/search?${new URLSearchParams({ q })}`, el("span", {}, found ? `All results for “${words}”` : `No suggestions. Search for “${q}”`)));
      list.replaceChildren(...groups);
      list.hidden = false;
      input.setAttribute("aria-expanded", "true");
      select(-1);
    };
    const load = async (q: string) => {
      pending?.abort();
      pending = new AbortController();
      const mine = ++seq;
      try {
        const res = await fetch(`/api/shop/suggest?${new URLSearchParams({ q })}`, { signal: pending.signal, headers: { accept: "application/json" } });
        if (!res.ok) { if (mine === seq) close(); return; }
        const data = await res.json();
        if (mine === seq && input.value.trim() === q) show(data, q);
      } catch (err) { if (!(err instanceof DOMException && err.name === "AbortError")) close(); }
    };
    input.addEventListener("input", () => {
      clearTimeout(timer);
      const q = input.value.trim();
      if ([...q].length < 2) { pending?.abort(); close(); return; }
      timer = window.setTimeout(() => void load(q), 150);
    });
    input.addEventListener("keydown", (e) => {
      if (list.hidden || !options.length) return;
      if (e.key === "ArrowDown") { e.preventDefault(); select((active + 1) % options.length); }
      else if (e.key === "ArrowUp") { e.preventDefault(); select(active <= 0 ? options.length - 1 : active - 1); }
      else if (e.key === "Enter" && active >= 0) { e.preventDefault(); location.href = options[active].href; }
      else if (e.key === "Escape") { e.preventDefault(); close(); }
    });
    // Closing on blur waits a moment so a click on a suggestion still lands.
    input.addEventListener("blur", () => setTimeout(() => { if (!form.contains(document.activeElement)) close(); }, 150));
    document.addEventListener("click", (e) => { if (!form.contains(e.target as Node)) close(); });
  });
}
