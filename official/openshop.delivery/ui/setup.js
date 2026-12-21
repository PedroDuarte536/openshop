// The page "Delivery prices". Everything typed goes into `s`; the addon's code checks it when it is saved.
let s, ready = false, dirty = false;
const UNIT = { weight: ["kg", 1000], value: ["", 100], items: ["pieces", 1] };
const idOf = (name, taken) => { const base = name.toLowerCase().normalize("NFD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24) || "x"; let id = base, n = 2; while (taken.includes(id)) id = `${base}-${n++}`; return id; };
const changed = () => { dirty = true; say("done", ""); };
/** An input that keeps `o[k]` up to date. */
const field = (o, k, props = {}) => make("input", { value: o[k] ?? "", ...props, oninput: (e) => { o[k] = e.target.value; changed(); } });
const amount = (o, k, per, props = {}) => make("input", { type: "number", min: 0, step: per === 1 ? 1 : 0.01, value: o[k] === null || o[k] === undefined ? "" : per === 100 ? money(o[k]) : o[k] / per, ...props, oninput: (e) => { o[k] = e.target.value === "" ? null : Math.round(Number(e.target.value) * per); changed(); } });
const label = (title, input, help) => make("label", { className: "f" }, title, input, help && make("small", { className: "muted" }, help));
const remove = (list, x, what) => make("button", { type: "button", className: "btn sm danger", "aria-label": `Remove ${what}`, onclick: () => { list.splice(list.indexOf(x), 1); changed(); draw(); } }, "Remove");
const add = (text, fn) => make("button", { type: "button", className: "btn sm", onclick: () => { fn(); changed(); draw(); } }, text);
const card = (title, help, ...c) => make("section", { className: "card" }, make("h3", {}, title), help && make("p", { className: "muted" }, help), ...c);

function start() {
  const q = { country: "PT", standard: 490, express: null, abroad: null };
  return make("section", { className: "card start", id: "start" }, make("h3", {}, "Start with the usual"), make("p", { className: "muted" }, "Answer these, look at what comes out below, and save. Everything can be changed."),
    make("div", { className: "grid" },
      label("You deliver from", make("select", { value: q.country, onchange: (e) => { q.country = e.target.value; } }, COUNTRIES.map((c) => make("option", { value: c, selected: c === q.country }, countryName(c))))),
      label("Standard delivery there", amount(q, "standard", 100)), label("Express delivery there", amount(q, "express", 100), "Empty: no express"), label("To every other country", amount(q, "abroad", 100), "Empty: you don't deliver abroad"),
      make("button", { type: "button", className: "btn primary", onclick: () => {
        if (q.standard === null) return say("error", "Enter what standard delivery costs (0 is fine).");
        s.ways = [{ id: "standard", title: "Standard", days: "2 to 4 days", tracking: "" }, ...(q.express !== null ? [{ id: "express", title: "Express", days: "The next day", tracking: "" }] : [])];
        s.zones = [{ id: "home", name: countryName(q.country), countries: [q.country], postcodes: [], days: {}, prices: { standard: [{ upTo: null, cents: q.standard }], ...(q.express !== null ? { express: [{ upTo: null, cents: q.express }] } : {}) } }, ...(q.abroad !== null ? [{ id: "abroad", name: "Everywhere else", countries: ["*"], postcodes: [], days: { standard: "5 to 10 days" }, prices: { standard: [{ upTo: null, cents: q.abroad }] } }] : [])];
        changed(); draw();
      } }, "Fill in")));
}
function zone(z) {
  const [unit, per] = UNIT[s.basis];
  const chips = make("div", { className: "chips" }, z.countries.map((c) => make("span", { className: "chip" }, countryName(c), make("button", { type: "button", "aria-label": `Remove ${countryName(c)}`, onclick: () => { z.countries = z.countries.filter((x) => x !== c); changed(); draw(); } }, "✕"))),
    make("select", { "aria-label": `Add a country to ${z.name}`, onchange: (e) => { if (e.target.value) { z.countries.push(e.target.value); if (!z.name) z.name = countryName(e.target.value); changed(); draw(); } } }, make("option", { value: "" }, "+ Add a country"), ["*", ...COUNTRIES].filter((c) => !z.countries.includes(c)).map((c) => make("option", { value: c }, countryName(c)))));
  return make("div", { className: "zone", "data-zone": z.name },
    make("div", { className: "grid top" }, label("Zone", field(z, "name", { placeholder: "e.g. Portugal" })), label("Only these postcodes", make("input", { value: z.postcodes.join(", "), placeholder: "All", oninput: (e) => { z.postcodes = e.target.value.split(",").map((p) => p.trim()).filter(Boolean); changed(); } }), "e.g. 9* for the islands, or 1000-1999"), make("div", { className: "end" }, remove(s.zones, z, z.name || "this zone"))), chips,
    make("div", { className: "prices" }, s.ways.map((w) => {
      const rows = (z.prices[w.id] ??= []);
      return make("div", { className: "way", "data-way": w.title }, make("h4", {}, w.title),
        rows.map((r) => make("div", { className: "row2" }, "up to", amount(r, "upTo", per, { placeholder: "any", "aria-label": "Up to", step: s.basis === "items" ? 1 : 0.01 }), `${unit} costs`, amount(r, "cents", 100, { "aria-label": "Price" }), make("button", { type: "button", className: "btn sm", "aria-label": "Remove this price", onclick: () => { rows.splice(rows.indexOf(r), 1); changed(); draw(); } }, "✕"))),
        add(rows.length ? "+ Another price" : "+ Price", () => rows.push({ upTo: null, cents: rows.at(-1)?.cents ?? 0 })), rows.length ? make("div", { className: "days" }, make("input", { value: z.days[w.id] ?? "", placeholder: w.days || "How long it takes", "aria-label": `${w.title}: how long it takes here`, oninput: (e) => { z.days[w.id] = e.target.value; changed(); } })) : make("small", { className: "muted" }, " Not offered here"));
    })));
}
const trial = { country: "", postcode: "", grams: 1000, cents: 3000, pieces: 1 };
function tryOut() {
  trial.country ||= s.zones.flatMap((z) => z.countries).find((c) => c !== "*") ?? "PT";
  const out = make("div", { id: "trial", role: "status" });
  const run = async () => {
    try {
      const r = await openshop.call("tryOut", { setup: s, ...trial });
      out.replaceChildren(r.ways.length ? make("table", {}, make("tbody", {}, r.ways.map((w) => make("tr", {}, make("td", {}, make("b", {}, w.title), make("small", {}, w.days)), make("td", {}, w.cents ? money(w.cents) : "Free"))))) : make("p", {}, { country: "You don't deliver there.", tooMuch: "Nothing covers this much: add a price without “up to”, or customers can't order it.", pickupOnly: "Only to pick up." }[r.reason]));
    } catch (e) { out.replaceChildren(make("p", { className: "error" }, e.message)); }
  };
  return card("Try it out", "What a customer would be offered with what is on this page, saved or not.", make("div", { className: "grid" },
    label("Country", make("select", { onchange: (e) => { trial.country = e.target.value; } }, COUNTRIES.map((c) => make("option", { value: c, selected: c === trial.country }, countryName(c))))), label("Postcode", make("input", { value: trial.postcode, oninput: (e) => { trial.postcode = e.target.value; } })),
    label("Weight (kg)", make("input", { type: "number", min: 0, step: 0.1, value: trial.grams / 1000, oninput: (e) => { trial.grams = Math.round(Number(e.target.value) * 1000); } })), label("Order value", make("input", { type: "number", min: 0, step: 0.01, value: trial.cents / 100, oninput: (e) => { trial.cents = Math.round(Number(e.target.value) * 100); } })), label("Pieces", make("input", { type: "number", min: 1, step: 1, value: trial.pieces, oninput: (e) => { trial.pieces = Number(e.target.value); } })),
    make("button", { type: "button", className: "btn", onclick: run }, "Show")), out);
}
function draw() {
  const basis = make("select", { onchange: (e) => { s.basis = e.target.value; for (const z of s.zones) for (const rows of Object.values(z.prices)) for (const r of rows) r.upTo = null; changed(); draw(); } }, [["weight", "The weight"], ["value", "The value of the products"], ["items", "The number of pieces"]].map(([v, t]) => make("option", { value: v, selected: v === s.basis }, t)));
  const check = (k, t) => make("label", { className: "c" }, make("input", { type: "checkbox", checked: s[k], onchange: (e) => { s[k] = e.target.checked; changed(); } }), t);
  $("page").className = "";
  $("page").replaceChildren(...[
    !ready && make("p", { className: "muted", id: "off" }, "Not set up yet: customers aren't asked about delivery, and it costs nothing."), !s.zones.length && !s.ways.length && start(),
    card("Ways to deliver", "What customers choose from. Offers can be for each of them (Discounts).", s.ways.map((w) => make("div", { className: "line ways" }, label("Name", make("input", { value: w.title, oninput: (e) => { w.title = e.target.value; changed(); }, onchange: draw })), label("How long it takes", field(w, "days", { placeholder: "2 to 4 days" })), label("Tracking address", field(w, "tracking", { placeholder: "https://carrier.example/track/{number}" })), remove(s.ways, w, w.title || "this way"))),
      add("+ Add a way", () => s.ways.push({ id: idOf("way", s.ways.map((w) => w.id)), title: "", days: "", tracking: "" }))),
    card("Where to, and for how much", "A country that is in no zone can't be chosen for delivery.", make("div", { className: "grid" }, label("Prices depend on", basis), s.basis === "weight" && label("Products without a weight count as (g)", amount(s, "unknownGrams", 1), "Weights are on each product, and in product files")), make("br"), s.zones.map(zone), s.ways.length ? add("+ Add a zone", () => s.zones.push({ id: idOf("zone", s.zones.map((z) => z.id)), name: "", countries: [], postcodes: [], prices: {}, days: {} })) : make("p", { className: "muted" }, "Add a way to deliver first.")),
    card("Places to pick up", "Free for the customer. The address is shown in the checkout and on the order.", s.places.map((p) => make("div", { className: "line places" }, label("Name", field(p, "name")), label("Address", field(p, "address")), label("Opening hours", field(p, "hours")), remove(s.places, p, p.name || "this place"))), add("+ Add a place", () => s.places.push({ id: idOf("place", s.places.map((p) => p.id)), name: "", address: "", hours: "" }))),
    card("Orders and labels", null, check("note", "Customers can leave a note for the driver"), check("markShipped", "Set the order to “Shipped” when its shipment is sent or collected"), label("Your address, for labels", make("textarea", { rows: 4, value: s.sender, oninput: (e) => { s.sender = e.target.value; changed(); } }))),
    tryOut(),
  ].filter(Boolean));
  $("bar").hidden = false;
}
$("save").onclick = async () => {
  $("save").disabled = true; say("error", ""); say("done", "");
  for (const w of s.ways) if (/^way(-\d+)?$/.test(w.id) && w.title) { const id = idOf(w.title, s.ways.filter((x) => x !== w).map((x) => x.id)); for (const z of s.zones) { if (z.prices[w.id]) { z.prices[id] = z.prices[w.id]; delete z.prices[w.id]; } if (z.days[w.id]) { z.days[id] = z.days[w.id]; delete z.days[w.id]; } } w.id = id; }
  for (const p of s.places) if (/^place(-\d+)?$/.test(p.id) && p.name) p.id = idOf(p.name, s.places.filter((x) => x !== p).map((x) => x.id));
  try { const r = await openshop.call("saveSetup", s); s = r.setup; ready = r.ready; dirty = false; draw(); say("done", ready ? "Saved. The checkout uses it now." : "Saved."); }
  catch (e) { say("error", e.message); }
  $("save").disabled = false;
};
addEventListener("beforeunload", (e) => { if (dirty) e.preventDefault(); });
openshop.call("setup").then((r) => { s = r.setup; ready = r.ready; draw(); }, (e) => { $("page").textContent = e.message; });
