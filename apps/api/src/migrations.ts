import { DuplicateKeyError } from "@openshop/db";
import { SYSTEM_PAGES, type Node } from "@openshop/renderer";
import { defaultTogether } from "@openshop/pricing";
import { rememberCosts } from "./costs.ts";
import { identityId } from "./identity.ts";
import { cleanPage } from "./pages.ts";
import { CURRENCIES, cleanLook, currencySymbol, DEFAULT_NAME, forgetSettings, getSettings } from "./settings.ts";
import { PERMISSION_IDS } from "@openshop/iam";
import { audit } from "./audit.ts";
import type { Db, DiscountDoc, Page, StaffGroup, ShopSettings } from "./types.ts";

/**
 * One-time backfill (owner decision P-b): orders placed before discounts existed count towards "first N orders".
 * Counts non-cancelled orders per identity (normalised email).
 */
export async function migrateIdentities(db: Db): Promise<void> {
  const s = await getSettings(db);
  if (s.migrations?.identities) return;
  const counts = new Map<string, number>();
  for (const o of await db.orders.find({})) {
    if (o.status === "cancelled") continue;
    const id = o.identityId ?? identityId(o.customer.email);
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  for (const [id, orders] of counts) {
    try { await db.identities.insert({ id, orders }); }
    catch (e) { if (!(e instanceof DuplicateKeyError)) throw e; await db.identities.update(id, { orders }); }
  }
  await db.settings.update("shop", { migrations: { ...(s.migrations ?? {}), identities: new Date().toISOString() } });
  forgetSettings(db);
}

/**
 * One-time upgrade to staff accounts (IAM v2). Before, every backoffice user was a full admin.
 * - One user becomes the owner (sudo): the only user; else the one whose email is ADMIN_EMAIL; else the first by email (with a warning).
 * - Every other user becomes an active member of a new "Shop manager (migrated)" group with all 17 permissions, so nobody
 *   loses anything they could do before (team and security functions didn't exist).
 * - Everyone gets a name, a session version (tokens from before the upgrade are refused: one sign-in after deploying)
 *   and an email reservation. Duplicate emails (not expected) keep the first user; the others are suspended.
 */
export async function migrateIam(db: Db, opts: { adminEmail?: string } = {}): Promise<void> {
  const s = await getSettings(db);
  if (s.migrations?.iam) return;
  const users = (await db.users.find({})).sort((a, b) => a.email.localeCompare(b.email));
  const legacy = users.filter((u) => u.status === undefined);
  if (legacy.length) {
    const admin = opts.adminEmail?.trim().toLowerCase();
    const hasSudo = users.some((u) => u.sudo === true);
    const sudo = hasSudo ? null : legacy.length === 1 ? legacy[0] : legacy.find((u) => u.email === admin) ?? legacy[0];
    if (sudo && legacy.length > 1 && sudo.email !== admin) console.warn(`IAM migration: ${sudo.email} became the owner account (set ADMIN_EMAIL to choose).`);
    const at = new Date().toISOString();
    let group: StaffGroup | null = null;
    const seen = new Set(users.filter((u) => u.status !== undefined).map((u) => u.email));
    for (const u of legacy) {
      const dup = seen.has(u.email);
      seen.add(u.email);
      const isSudo = u.id === sudo?.id;
      await db.users.update(u.id, {
        name: u.name ?? u.email.split("@")[0], status: dup ? "suspended" : "active", sudo: isSudo, sessionVersion: u.sessionVersion ?? 0, version: 1,
        createdAt: u.createdAt ?? at, createdBy: null, activatedAt: u.activatedAt ?? at, lastLoginAt: u.lastLoginAt ?? null,
      });
      if (dup) { console.warn(`IAM migration: duplicate email ${u.email}; the later account was suspended.`); continue; }
      try { await db.staffEmails.insert({ id: u.email, userId: u.id }); } catch (e) { if (!(e instanceof DuplicateKeyError)) throw e; }
      if (!isSudo) {
        group ??= await db.staffGroups.insert({ name: "Shop manager (migrated)", description: "Created by the upgrade for backoffice users who had full access before.", permissions: [...PERMISSION_IDS], template: "shop-manager", createdAt: at, updatedAt: at, createdBy: "system", version: 1 });
        try { await db.staffMemberships.insert({ id: `${group.id}:${u.id}`, groupId: group.id, userId: u.id, addedAt: at, addedBy: "system" }); } catch (e) { if (!(e instanceof DuplicateKeyError)) throw e; }
      }
    }
    await audit(db, "system", "migrate", "staff", "iam", undefined, { owner: sudo?.email ?? null, members: legacy.length - (sudo ? 1 : 0) });
  }
  await db.settings.update("shop", { migrations: { ...((await getSettings(db)).migrations ?? {}), iam: new Date().toISOString() } });
  forgetSettings(db);
}

/**
 * One-time upgrade: "can be combined with automatic offers" became a switch for each kind of offer. What shoppers pay
 * doesn't change. The costs of addons that are on get their place in the list.
 */
export async function migrateOffers(db: Db): Promise<void> {
  const s = await getSettings(db);
  if (s.migrations?.offers) return;
  for (const d of await db.discounts.find({})) {
    if (d.together) continue;
    await db.discounts.update(d.id, { together: { ...defaultTogether(d), ...(d.trigger === "code" ? { products: !!(d as unknown as { combinable?: boolean }).combinable } : {}) }, groupIds: [], combinable: undefined } as Partial<DiscountDoc>);
  }
  await rememberCosts(db);
  await db.settings.update("shop", { migrations: { ...((await getSettings(db)).migrations ?? {}), offers: new Date().toISOString() } });
  forgetSettings(db);
}

const sameShape = (a: unknown, b: unknown) => { const of = (v: unknown) => JSON.stringify(v).replace(/"id":"[^"]*",?/g, ""); return of(a) === of(b); };
const textsOf = (n: Node): string[] => [...Object.values(n.props).filter((v): v is string => typeof v === "string"), ...(n.children ?? []).flatMap(textsOf)];
/** A first section with links to the shop and no big title; a last one with a copyright line. That is what the templates made. */
const isHeader = (n: Node | undefined): n is Node => !!n && textsOf(n).some((t) => t === "/shop" || t === "/shop/cart") && !JSON.stringify(n).includes('"level":1') && textsOf(n).join("").length < 600;
const isFooter = (n: Node | undefined): n is Node => !!n && textsOf(n).some((t) => /©|rights reserved/i.test(t));

/** A button to the cart becomes the one that shows how much is in it. */
const countsCart = (n: Node): Node => (n.type === "button" && n.props.href === "/shop/cart" && !n.props.label2 ? { ...n, type: "cartLink", props: { label: n.props.label, icon: false } } : { ...n, ...(n.children ? { children: n.children.map(countsCart) } : {}) });

/**
 * One-time upgrade: each page used to bring its own copy of the colours, the currency, the header and the footer. Now the
 * shop has one of each. The front page's become the shop's, and every page that had the same ones uses those; pages that
 * were different stay exactly as they were. Carts get a date, so that old ones can go.
 */
export async function migrateSite(db: Db): Promise<void> {
  const s = await getSettings(db);
  if (s.migrations?.site) return;
  const pages = await db.pages.find({}), home = pages.find((p) => p.slug === "home" && !p.system), old = pages.filter((p) => p.layout === undefined), set: Partial<ShopSettings> = {};
  if (old.length) {
    const from = home ?? old.find((p) => p.system) ?? old[0], look = cleanLook(from.theme), first = from.nodes[0], last = from.nodes.at(-1);
    const header = isHeader(first) ? first : null, footer = from.nodes.length > 1 && isFooter(last) ? last : null;
    const symbol = (from.theme as { currency?: string } | null)?.currency?.trim();
    set.theme = look;
    if (symbol) set.currency = CURRENCIES.find((c) => c === symbol) ?? ["EUR", "USD", "GBP"].find((c) => currencySymbol(c) === symbol) ?? CURRENCIES.find((c) => currencySymbol(c) === symbol) ?? s.currency;
    const brand = header && textsOf(header).find((t) => t.length > 1 && t.length <= 40 && !/^[/#]|^https?:|^(shop|search|cart|home|menu|solid|ghost|outline|soft|sm|md|lg|boxed|full)$/i.test(t));
    if (s.name === DEFAULT_NAME && brand) set.name = brand;
    for (const [key, node] of [["header", header], ["footer", footer]] as const) {
      const sp = SYSTEM_PAGES.find((x) => x.key === key)!;
      if (node && !pages.some((p) => p.system === key)) await db.pages.insert({ ...cleanPage({ slug: `system-${key}`, title: sp.name, nodes: [countsCart(node)] }), system: key });
    }
    for (const p of old) {
      const top = header !== null && sameShape(p.nodes[0], header), bottom = footer !== null && p.nodes.length > 1 && sameShape(p.nodes.at(-1), footer);
      // Only a page that had both can use the shop's: with one of them it would get a second header or footer.
      const shared = (top || !header) && (bottom || !footer) && (top || bottom), nodes = shared ? p.nodes.slice(top ? 1 : 0, bottom ? -1 : undefined) : p.nodes;
      const own = cleanLook(p.theme);
      await db.pages.update(p.id, { layout: shared ? "shop" : "bare", nodes, theme: sameShape(own, look) ? null : own, html: "" } as Partial<Page>);
    }
  }
  for (const c of await db.carts.find({})) if (!c.updatedAt) await db.carts.update(c.id, { updatedAt: new Date().toISOString() });
  await db.settings.update("shop", { ...set, migrations: { ...(s.migrations ?? {}), site: new Date().toISOString() } });
  forgetSettings(db);
}
