// What delivery costs. Plain functions without the shop, so that every rule can be tested by itself.
//
// A setup has ways (how something is delivered: "Standard", "Express"), zones (where to, with a price table per way) and
// places where customers can pick things up.

/** A bundle weighs what was entered for it, or what is in it. */
const gramsOf = (i, unknown) => i.values?.weight ?? (i.components?.length ? i.components.reduce((n, c) => n + c.qty * (c.values?.weight ?? unknown), 0) : unknown);
const extraOf = (i) => i.values?.surcharge ?? (i.components ?? []).reduce((n, c) => n + c.qty * (c.values?.surcharge ?? 0), 0);
const pickupOnly = (i) => i.values?.pickupOnly === true || (i.components ?? []).some((c) => c.values?.pickupOnly === true);

export const parcel = (items, unknown = 0) => ({
  grams: items.reduce((n, i) => n + i.qty * gramsOf(i, unknown), 0), pieces: items.reduce((n, i) => n + i.qty, 0),
  extraCents: Math.round(items.reduce((n, i) => n + i.qty * extraOf(i), 0) * 100), pickupOnly: items.filter(pickupOnly).map((i) => i.name),
});

const squeeze = (s) => String(s ?? "").toUpperCase().replace(/[\s-]/g, "");
/** "9*" matches 9500-321, "1000" only 1000, and "1000-1999" what is in between. */
export function postcodeFits(pattern, postcode) {
  const p = pattern.toUpperCase().trim(), code = squeeze(postcode), range = /^(\d{2,8})\s*-\s*(\d{2,8})$/.exec(p);
  if (!code) return false;
  if (range && range[1].length === range[2].length) { const n = Number(code.slice(0, range[1].length)); return /^\d+$/.test(code.slice(0, range[1].length)) && n >= Number(range[1]) && n <= Number(range[2]); }
  return p.endsWith("*") ? code.startsWith(squeeze(p.slice(0, -1))) : code === squeeze(p);
}

/** The zone of an address: one with matching postcodes goes before one for the whole country, and that before "*". */
export function zoneOf(setup, country, postcode) {
  const here = setup.zones.filter((z) => z.countries.includes(country));
  return here.find((z) => z.postcodes?.length && z.postcodes.some((p) => postcodeFits(p, postcode))) ?? here.find((z) => !z.postcodes?.length) ?? setup.zones.find((z) => z.countries.includes("*")) ?? null;
}

/** The first row that covers the amount. A row without `upTo` covers everything; without such a row, more isn't possible. */
export const rowFor = (rows, amount) => [...rows].sort((a, b) => (a.upTo ?? Infinity) - (b.upTo ?? Infinity)).find((r) => r.upTo === null || amount <= r.upTo) ?? null;

/** What a setup measures: grams, cents or pieces. */
export const amountOf = (basis, p, productsCents) => (basis === "value" ? productsCents : basis === "items" ? p.pieces : p.grams);

/** Every way this can get to the customer. `reason`: why there is none. */
export function waysTo(setup, { country, postcode, items, productsCents }) {
  const p = parcel(items, setup.unknownGrams), zone = zoneOf(setup, country, postcode), amount = amountOf(setup.basis, p, productsCents);
  const sent = p.pickupOnly.length || !zone ? [] : setup.ways.flatMap((w) => {
    const row = rowFor(zone.prices[w.id] ?? [], amount);
    return row ? [{ id: w.id, title: w.title, days: zone.days?.[w.id] || w.days || "", cents: row.cents + p.extraCents }] : [];
  });
  const picked = setup.places.map((x) => ({ id: `pickup-${x.id}`, title: `Pick up: ${x.name}`, days: [x.address, x.hours].filter(Boolean).join(" · "), cents: 0, place: x }));
  const reason = sent.length || picked.length ? null : p.pickupOnly.length ? "pickupOnly" : !zone ? "country" : "tooMuch";
  return { ways: [...sent, ...picked], pickupOnly: p.pickupOnly, reason, grams: p.grams };
}
