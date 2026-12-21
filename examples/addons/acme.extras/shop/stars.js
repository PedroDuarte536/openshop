// A block in plain JavaScript: a function that gets an empty element, and { settings, page, shop }. The browser refuses
// anything that turns text into markup (innerHTML), so elements are made one by one.
const make = (tag, props = {}, ...children) => { const e = Object.assign(document.createElement(tag), props); e.append(...children); return e; };

export default async function stars(el, { page, shop }) {
  if (!page.product) return;
  const productId = page.product.id, row = make("div", { role: "group", ariaLabel: "Rate this product" }), note = make("small", { role: "status" });
  Object.assign(el.style, { display: "grid", gap: "4px", marginTop: "14px" });
  const buttons = [1, 2, 3, 4, 5].map((n) => make("button", { type: "button", textContent: "★", ariaLabel: `${n} ${n === 1 ? "star" : "stars"}`, onclick: () => show(shop.call("rate", { productId, stars: n })) }));
  for (const b of buttons) Object.assign(b.style, { border: 0, background: "none", padding: "0 2px", font: "inherit", fontSize: "1.5rem", lineHeight: 1, cursor: "pointer" });
  row.append(...buttons);
  el.append(row, note);
  async function show(answer) {
    try {
      const { count, average, mine } = await answer;
      buttons.forEach((b, i) => { b.style.color = i < Math.round(mine ?? average ?? 0) ? "var(--accent)" : "var(--line)"; b.ariaPressed = String(mine === i + 1); });
      note.textContent = count ? `${average} of 5 from ${count} ${count === 1 ? "visitor" : "visitors"}${mine ? `, ${mine} from you` : ""}` : "Be the first to rate it";
    } catch (e) { note.textContent = e.message; }
  }
  await show(shop.call("ratings", { productId }));
}
