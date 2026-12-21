import type { FastifyInstance, FastifyReply } from "fastify";
import { instantToLocal, isValidTimeZone, offsetLabel, type FieldError } from "@openshop/pricing";
import { audit } from "./audit.ts";
import { COUNTRIES, countryName } from "./checkout/countries.ts";
import { describeAddons } from "./checkout/addons.ts";
import { CURRENCIES, cleanLook, currencySymbol, forgetSettings, getSettings, serverTimezone, zoneChanges } from "./settings.ts";
import { strictValidator } from "./strict.ts";
import type { CheckoutSettings, Db, ShopSettings } from "./types.ts";
import type { PricingService } from "./pricing-service.ts";
import type { Site } from "./site/site.ts";

const schema = {
  type: "object", additionalProperties: false,
  properties: {
    name: { type: "string", maxLength: 80, pattern: "\\S" }, currency: { type: "string", maxLength: 3 }, timezone: { type: "string", maxLength: 64 },
    display: { type: "object", additionalProperties: false, properties: { showOriginalPrice: { type: "boolean" }, showBadge: { type: "boolean" }, showAlternatives: { type: "boolean" } } },
    checkout: { type: "object", additionalProperties: false, properties: { countries: { type: "array", maxItems: 300, items: { type: "string", maxLength: 2 } }, unavailable: { type: "object", maxProperties: 200, additionalProperties: { enum: ["stop", "skip"] } } } },
  },
} as const;

/** The shop's name, money, time zone, look and checkout. */
export function registerSettingsAdmin(admin: FastifyInstance, { db, pricing, site, now = Date.now }: { db: Db; pricing: PricingService; site: Site; now?: () => number }) {
  const perm = (p: "authenticated" | "settings.manage" | "pages.manage") => ({ config: { perm: p } });
  const invalid = (reply: FastifyReply, errors: FieldError[]) => reply.code(400).send({ error: "Please fix the highlighted fields.", fields: errors })
  const view = async () => {
    const s = await getSettings(db), t = now();
    return { name: s.name, currency: s.currency, currencySymbol: currencySymbol(s.currency), timezone: s.timezone, timezoneConfirmed: s.timezoneConfirmed, display: s.display, checkout: s.checkout, serverTimezone: serverTimezone(), offset: offsetLabel(t, s.timezone), nowLocal: instantToLocal(t, s.timezone) };
  };
  admin.get("/api/settings", perm("authenticated"), view);
  /** What the settings can be chosen from, and which addons take part in the checkout. */
  admin.get("/api/settings/choices", perm("settings.manage"), async () => ({
    currencies: CURRENCIES.map((code) => ({ code, name: new Intl.DisplayNames("en", { type: "currency" }).of(code) ?? code })), countries: COUNTRIES.map((code) => ({ code, name: countryName(code) })), checkoutAddons: await describeAddons(db),
  }));

  admin.get<{ Querystring: { tz?: string } }>("/api/settings/timezone-impact", perm("settings.manage"), async (req, reply) => {
    const tz = req.query.tz ?? "";
    if (!isValidTimeZone(tz)) return invalid(reply, [{ field: "tz", message: "unknown time zone" }]);
    return { timezone: tz, offset: offsetLabel(now(), tz), changes: zoneChanges(await db.discounts.find({}), tz, now()) };
  });

  admin.patch("/api/settings", { ...perm("settings.manage"), schema: { body: schema }, validatorCompiler: strictValidator }, async (req, reply) => {
    const b = req.body as { name?: string; currency?: string; timezone?: string; display?: Record<string, boolean>; checkout?: Partial<CheckoutSettings> };
    const cur = await getSettings(db), user = req.userId ?? "unknown";
    if (b.timezone !== undefined && !isValidTimeZone(b.timezone)) return invalid(reply, [{ field: "timezone", message: "unknown time zone" }]);
    if (b.currency !== undefined && !CURRENCIES.includes(b.currency)) return invalid(reply, [{ field: "currency", message: "unknown currency" }]);
    const unknown = b.checkout?.countries?.filter((c) => !COUNTRIES.includes(c)) ?? [];
    if (unknown.length) return invalid(reply, [{ field: "checkout.countries", message: `unknown country: ${unknown[0]}` }]);
    const patch: Partial<ShopSettings> = { updatedAt: new Date(now()).toISOString(), updatedBy: user };
    if (b.name !== undefined) patch.name = b.name.trim();
    if (b.currency !== undefined) patch.currency = b.currency;
    if (b.display) patch.display = { ...cur.display, ...b.display };
    if (b.checkout) patch.checkout = { ...cur.checkout, ...b.checkout, ...(b.checkout.countries ? { countries: [...new Set(b.checkout.countries)].sort() } : {}) };
    if (b.timezone !== undefined) {
      patch.timezone = b.timezone;
      patch.timezoneConfirmed = true;
      if (b.timezone !== cur.timezone) {
        for (const c of zoneChanges(await db.discounts.find({}), b.timezone, now())) {
          const d = (await db.discounts.get(c.id))!;
          // Keep the stored wall-clock times consistent with the instants in the new zone.
          const schedule = { start: instantToLocal(Date.parse(c.newStartsAt), b.timezone), end: c.newEndsAt ? instantToLocal(Date.parse(c.newEndsAt), b.timezone) : null };
          await db.discounts.updateWhere(c.id, {}, { set: { startsAt: c.newStartsAt, endsAt: c.newEndsAt, schedule }, inc: { version: 1 } });
          await audit(db, user, "rezone", "discount", c.id, { startsAt: d.startsAt, endsAt: d.endsAt, schedule: d.schedule }, { startsAt: c.newStartsAt, endsAt: c.newEndsAt, schedule });
        }
      }
    }
    await db.settings.update("shop", patch);
    await audit(db, user, "update", "settings", "shop", { name: cur.name, currency: cur.currency, timezone: cur.timezone, display: cur.display, checkout: cur.checkout }, b);
    forgetSettings(db);
    pricing.invalidate();
    if (b.name !== undefined || b.currency !== undefined) await site.changed();
    return view();
  });

  // The look every page shares. Whoever designs pages may change it.
  admin.get("/api/look", perm("pages.manage"), async () => { const s = await getSettings(db); return { name: s.name, currency: currencySymbol(s.currency), theme: s.theme }; });
  admin.put("/api/look", { ...perm("pages.manage"), schema: { body: { type: "object", required: ["theme"], additionalProperties: false, properties: { theme: { type: "object" } } } } }, async (req) => {
    const cur = await getSettings(db), theme = cleanLook((req.body as { theme: unknown }).theme);
    if (JSON.stringify(theme) !== JSON.stringify(cur.theme)) {
      await db.settings.update("shop", { theme });
      await audit(db, req.userId ?? "unknown", "update", "settings", "shop", { theme: cur.theme }, { theme });
      forgetSettings(db);
      await site.changed();
    }
    return { name: cur.name, currency: currencySymbol(cur.currency), theme };
  });
}
