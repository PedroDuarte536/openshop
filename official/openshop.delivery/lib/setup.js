// Checks what is typed on the page "Delivery prices", and says in words what is wrong.
export const EMPTY = { basis: "weight", unknownGrams: 500, ways: [], zones: [], places: [], sender: "", markShipped: true, note: true };
const ID = /^[a-z0-9][a-z0-9-]{0,29}$/;
const bad = (message) => { throw new Error(message); };
const text = (v, what, max, needed = false) => { const s = typeof v === "string" ? v.trim() : ""; if (needed && !s) bad(`${what} is missing.`); if (s.length > max) bad(`${what} is too long (at most ${max} characters).`); return s; };
const list = (v, what, max) => (Array.isArray(v) && v.length <= max ? v : bad(`There can be at most ${max} ${what}.`));
const cents = (v, what) => (Number.isSafeInteger(v) && v >= 0 && v <= 10_000_000 ? v : bad(`${what} must be 0 or more.`));
const unique = (all, what) => { if (new Set(all).size !== all.length) bad(`Two ${what} have the same name.`); };

export function checkSetup(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const basis = ["weight", "value", "items"].includes(r.basis) ? r.basis : bad("Choose what prices depend on.");
  const ways = list(r.ways, "ways to deliver", 12).map((w) => {
    const title = text(w.title, "The name of a way to deliver", 60, true), tracking = text(w.tracking, "The tracking address", 300);
    if (tracking && !(/^https:\/\/[^\s"'<>]+$/.test(tracking) && tracking.includes("{number}"))) bad(`${title}: the tracking address must start with https:// and have {number} where the tracking number goes.`);
    return { id: ID.test(w.id) && !/^pickup(-|$)/.test(w.id) ? w.id : bad(`${title} needs another name.`), title, days: text(w.days, `${title}: how long it takes`, 60), tracking };
  });
  unique(ways.map((w) => w.id), "ways to deliver"); unique(ways.map((w) => w.title.toLowerCase()), "ways to deliver");
  const taken = new Map();
  const zones = list(r.zones, "zones", 60).map((z) => {
    const name = text(z.name, "The name of a zone", 60, true);
    const countries = [...new Set(list(z.countries, `countries in ${name}`, 250))].map((c) => (/^([A-Z]{2}|\*)$/.test(c) ? c : bad(`${name}: "${c}" isn't a country code.`)));
    if (!countries.length) bad(`${name} has no countries.`);
    const postcodes = [...new Set(list(z.postcodes ?? [], `postcodes in ${name}`, 100).map((p) => text(p, `${name}: a postcode`, 20, true)))];
    if (!postcodes.length) for (const c of countries) { if (taken.has(c)) bad(`${c === "*" ? "“Everywhere else”" : c} is in ${taken.get(c)} and in ${name}. A country can be in one zone; zones with postcodes can be inside it.`); taken.set(c, name); }
    const prices = {}, days = {};
    for (const w of ways) {
      const rows = list(z.prices?.[w.id] ?? [], `rows for ${w.title} in ${name}`, 40).map((x) => ({ upTo: x.upTo === null || x.upTo === undefined ? null : Number.isSafeInteger(x.upTo) && x.upTo > 0 ? x.upTo : bad(`${name}, ${w.title}: "up to" must be more than 0.`), cents: cents(x.cents, `${name}, ${w.title}: a price`) }));
      if (new Set(rows.map((x) => x.upTo)).size !== rows.length) bad(`${name}, ${w.title}: two rows end at the same amount.`);
      if (rows.length) prices[w.id] = rows.sort((a, b) => (a.upTo ?? Infinity) - (b.upTo ?? Infinity));
      const d = text(z.days?.[w.id], `${name}, ${w.title}: how long it takes`, 60);
      if (d) days[w.id] = d;
    }
    if (!Object.keys(prices).length) bad(`${name} has no prices. Enter one, or remove the zone: then you don't deliver there.`);
    return { id: ID.test(z.id) ? z.id : bad(`${name} needs an id.`), name, countries, postcodes, prices, days };
  });
  unique(zones.map((z) => z.id), "zones");
  const places = list(r.places ?? [], "places to pick up", 30).map((p) => { const name = text(p.name, "The name of a place to pick up", 60, true); return { id: ID.test(p.id) ? p.id : bad(`${name} needs an id.`), name, address: text(p.address, `${name}: the address`, 200, true), hours: text(p.hours, `${name}: the opening hours`, 120) }; });
  unique(places.map((p) => p.id), "places to pick up");
  return { basis, unknownGrams: Number.isSafeInteger(r.unknownGrams) && r.unknownGrams >= 0 && r.unknownGrams <= 1_000_000 ? r.unknownGrams : bad("The weight of products without one must be 0 or more."), ways, zones, places, sender: text(r.sender, "The sender's address", 400), markShipped: r.markShipped !== false, note: r.note !== false };
}
export const isReady = (s) => !!s && (s.zones.length > 0 || s.places.length > 0);
