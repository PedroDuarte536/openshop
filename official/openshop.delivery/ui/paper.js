// Labels and packing lists: drawn into #paper, which is all that is printed (delivery.css).

/** A Code 39 barcode: letters, digits and a few signs, readable by every scanner. */
const BARS = Object.fromEntries("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-. *".split("").map((c, i) => [c, "nnnwwnwnn wnnwnnnnw nnwwnnnnw wnwwnnnnn nnnwwnnnw wnnwwnnnn nnwwwnnnn nnnwnnwnw wnnwnnwnn nnwwnnwnn wnnnnwnnw nnwnnwnnw wnwnnwnnn nnnnwwnnw wnnnwwnnn nnwnwwnnn nnnnnwwnw wnnnnwwnn nnwnnwwnn nnnnwwwnn wnnnnnnww nnwnnnnww wnwnnnnwn nnnnwnnww wnnnwnnwn nnwnwnnwn nnnnnnwww wnnnnnwwn nnwnnnwwn nnnnwnwwn wwnnnnnnw nwwnnnnnw wwwnnnnnn nwnnwnnnw wwnnwnnnn nwwnwnnnn nwnnnnwnw wwnnnnwnn nwwnnnwnn nwnnwnwnn".split(" ")[i]]));
function barcode(text) {
  const NS = "http://www.w3.org/2000/svg", svg = document.createElementNS(NS, "svg");
  let x = 0;
  for (const c of `*${text.toUpperCase()}*`) { [...(BARS[c] ?? BARS["-"])].forEach((w, i) => { const width = w === "w" ? 3 : 1; if (i % 2 === 0) { const r = document.createElementNS(NS, "rect"); for (const [k, v] of Object.entries({ x, y: 0, width, height: 40 })) r.setAttribute(k, v); svg.append(r); } x += width; }); x += 1; }
  svg.setAttribute("viewBox", `0 0 ${x} 40`); svg.setAttribute("preserveAspectRatio", "none"); svg.setAttribute("width", `${x * 0.3}mm`);
  return svg;
}
const kilos = (g) => `${(g / 1000).toFixed(2)} kg`;
const labelOf = (s, sender) => make("div", { className: "label" }, make("div", { className: "from" }, sender), make("div", { className: "to" }, make("b", {}, s.name), `\n${s.address}`, s.phone ? `\n${s.phone}` : ""), s.note && make("div", {}, `Note: ${s.note}`), make("div", { className: "foot" }, make("div", {}, make("b", {}, s.title), make("br"), `${kilos(s.grams)} · order ${s.number}`), barcode(s.number)));
const listOf = (s) => make("div", { className: "packing" }, make("h1", {}, `Packing list, order ${s.number}`), make("p", { className: "addr" }, `${s.name}\n${s.address}`), make("p", {}, `${s.title} · ${when(s.createdAt)}${s.note ? ` · Note: ${s.note}` : ""}`),
  make("table", {}, make("thead", {}, make("tr", {}, make("th", {}, ""), make("th", {}, "Pieces"), make("th", {}, "Product"), make("th", {}, "SKU"))), make("tbody", {}, s.items.flatMap((i) => [[i, 0], ...i.contains.map((c) => [c, 1])]).map(([i, inside]) => make("tr", {}, make("td", {}, inside || !i.contains?.length ? make("span", { className: "box" }) : ""), make("td", {}, String(i.qty)), make("td", {}, `${inside ? "– " : ""}${i.name}`), make("td", {}, i.sku ?? ""))))));
function toPaper(pages) { $("paper").replaceChildren(...pages); window.print(); }
