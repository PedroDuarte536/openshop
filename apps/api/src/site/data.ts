// Works out what each page of the shop shows. Every public address is here, and nothing personal is: see
// apps/storefront/src/lib/data.ts for what a page is given.
import { createHash } from "node:crypto";
import type { Node, ProductCard, Theme } from "@openshop/renderer";
import type { Design, PageData, Shop } from "@openshop/storefront/data";
import { cataloguePages, productPageContext, toCard, visible, type CataloguePages } from "../catalogue/product-page.ts";
import { searchFor } from "../catalogue/search/service.ts";
import type { Params } from "../catalogue/search/params.ts";
import { shopSearchPage } from "../catalogue/shop-search.ts";
import { collect, ensureSystemPages } from "../pages.ts";
import { cleanLook, currencySymbol, getSettings } from "../settings.ts";
import { extrasNow, type Shown } from "./addons.ts";
import type { Category, Db, Page, Product } from "../types.ts";

// The catalogue only changes as a whole: a new snapshot is another object.
const arranged = new WeakMap<object, CataloguePages>();

/** What all pages need, as it is now. */
export interface SiteNow { db: Db; shop: Shop; pages: Map<string, Page>; system: Map<string, Page>; catalogue: CataloguePages; categories: Category[] }

/** `latest`: wait for changes to the catalogue that are still being read (visitors don't). `preview`: with another theme. */
export async function siteNow(db: Db, latest = false, preview?: Shown & { look: boolean }): Promise<SiteNow> {
  await ensureSystemPages(db);
  const [settings, all, groups, snap, extras] = await Promise.all([getSettings(db), db.pages.find({}), db.variantGroups.find({}), searchFor(db).snapshot(latest ? "admin" : "public"), extrasNow(db, preview)]);
  const look = preview?.look && extras.look ? cleanLook({ ...settings.theme, ...extras.look }) : settings.theme;
  let catalogue = arranged.get(snap);
  if (!catalogue) arranged.set(snap, (catalogue = cataloguePages(snap, groups)));
  const categories = [...snap.categories].sort((a, b) => a.name.localeCompare(b.name));
  const symbol = currencySymbol(settings.currency), system = new Map(all.filter((p) => p.system).map((p) => [p.system as string, p]));
  const now: SiteNow = { db, pages: new Map(all.filter((p) => !p.system).map((p) => [p.slug, p])), system, catalogue, categories, shop: null as unknown as Shop };
  now.shop = {
    name: settings.name, currency: { code: settings.currency, symbol }, theme: { ...look, currency: symbol }, categories: categories.map((c) => ({ name: c.name, slug: c.slug })),
    header: design(now, system.get("header")!.nodes), footer: design(now, system.get("footer")!.nodes),
    slots: extras.slots, themeSettings: extras.themeSettings, ...(preview ? { preview: preview.theme?.manifest.name ?? "OpenShop's own look" } : {}),
  };
  return now;
}

/** A design with the products its grids show. */
function design(now: SiteNow, nodes: Node[]): Design {
  const lists: Record<string, ProductCard[]> = {};
  let products: Product[] | null = null;
  for (const g of collect(nodes, "productGrid")) {
    const p = g.props as { categoryId?: string; limit?: number; source?: string };
    if (p.source === "results") continue;
    products ??= [...now.catalogue.byId.values()].filter(visible).sort((a, b) => a.name.localeCompare(b.name));
    lists[g.id] = products.filter((x) => !p.categoryId || x.categoryId === p.categoryId).slice(0, p.limit ?? 4).map((x) => toCard(x, now.catalogue.available.get(x.id) ?? 0));
  }
  return { nodes, lists };
}

type Frame = Pick<PageData, "theme" | "bare">;
const frameOf = (now: SiteNow, p: Page): Frame => ({ ...(p.theme ? { theme: { ...p.theme, currency: now.shop.currency.symbol } as Theme } : {}), ...(p.layout === "bare" ? { bare: true } : {}) });
const named = (now: SiteNow, title: string) => `${title} · ${now.shop.name}`;

// The design of each kind of page is the same for thousands of them: worked out once per state of the shop.
const designs = new WeakMap<SiteNow, Map<string, Design & { frame: Frame }>>();
function systemDesign(now: SiteNow, key: "product" | "category" | "search") {
  let m = designs.get(now);
  if (!m) designs.set(now, (m = new Map()));
  let d = m.get(key);
  if (!d) { const p = now.system.get(key)!; m.set(key, (d = { ...design(now, p.nodes), frame: frameOf(now, p) })); }
  const { frame, ...rest } = d;
  return { design: rest, frame };
}

export const message = (now: SiteNow, heading: string, text: string): PageData => ({ kind: "message", shop: now.shop, title: named(now, heading), heading, text, noindex: true });
export const notFound = (now: SiteNow) => message(now, "Page not found", "This page doesn't exist, or not any more.");

/** Pages that are the same whoever opens them: their content comes from the shop's API. */
export const LIVE = { "/shop/cart": ["cart", "Your cart"], "/shop/checkout": ["checkout", "Checkout"], "/shop/account": ["account", "Your account"], "/shop/order": ["order", "Your order"], "/shop/account/link": ["link", "Set your password"] } as const;

/** Query parameters that change what a list shows. Any other (a campaign's, for example) means the plain page. */
export const isFiltered = (params: Params) => Object.keys(params).some((k) => /^(q|category|min|max|stock|sort|page|per|f\..+)$/.test(k));

/** What is at an address. null: nothing. `miss`: words someone searched for that found nothing. */
export async function pageAt(now: SiteNow, path: string, params: Params = {}): Promise<{ data: PageData; miss?: string } | null> {
  const { db, shop } = now;
  if (path === "/") { const home = now.pages.get("home"); return home ? { data: builderPage(now, home) } : null; }
  if (path === "/404") return { data: notFound(now) };
  if (path in LIVE) { const [kind, title] = LIVE[path as keyof typeof LIVE]; return { data: { kind, shop, title: named(now, title), noindex: true } }; }
  const [, area, name] = /^\/(s|shop\/category|shop\/product)\/([A-Za-z0-9_-]{1,80})$/.exec(path) ?? [];
  if (area === "s") { const p = now.pages.get(name); return p ? { data: builderPage(now, p) } : null; }
  if (area === "shop/product") {
    const p = now.catalogue.byId.get(name);
    if (!visible(p)) return null;
    const s = systemDesign(now, "product");
    return { data: { kind: "product", shop, title: named(now, p.name), product: productPageContext(now.catalogue, p), design: s.design, ...s.frame } };
  }
  const list = async (key: "category" | "search", o: { categoryId?: string | null; emptyWithoutQuery?: boolean }, title: (q: string) => string) => {
    const r = await shopSearchPage(db, params, { path, currency: shop.currency.symbol, ...o }), s = systemDesign(now, key);
    return { r, common: { shop, title: named(now, title(r.query)), results: r.results, search: r.search, design: s.design, ...s.frame, ...r.meta } };
  };
  if (path === "/search") {
    const { r, common } = await list("search", { emptyWithoutQuery: true }, (q) => (q ? `Results for ${q}` : "Search"));
    return { data: { kind: "search", query: r.query, ...common }, ...(r.miss ? { miss: r.query } : {}) };
  }
  const cat = area === "shop/category" ? now.categories.find((c) => c.slug === name) : null;
  if (path !== "/shop" && !cat) return null;
  const { common } = await list("category", { categoryId: cat?.id ?? null }, () => cat?.name ?? "All products");
  return { data: { kind: "category", category: cat ? { name: cat.name, slug: cat.slug } : { name: "All products", slug: "" }, ...common } };
}
const builderPage = (now: SiteNow, p: Page): PageData => ({ kind: "page", shop: now.shop, title: p.slug === "home" ? p.title : named(now, p.title), design: design(now, p.nodes), ...frameOf(now, p), ...(p.slug === "home" ? { canonical: "/", home: true } : {}) });

/** Every address that is made in advance. */
export function* addresses(now: SiteNow): Generator<string> {
  if (now.pages.has("home")) yield "/";
  yield "/404"; yield "/shop"; yield "/search";
  yield* Object.keys(LIVE);
  for (const slug of now.pages.keys()) yield `/s/${slug}`;
  for (const c of now.categories) yield `/shop/category/${c.slug}`;
  for (const p of now.catalogue.byId.values()) if (visible(p)) yield `/shop/product/${p.id}`;
}

const hashes = new WeakMap<object, string>();
const hash = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("base64url").slice(0, 22);
const sharedHash = (o: object) => { let h = hashes.get(o); if (!h) hashes.set(o, (h = hash(o))); return h; };
/** Two pages with the same fingerprint look the same. The parts thousands of pages share are only read once. */
export function fingerprint(d: PageData): string {
  const { shop, ...rest } = d;
  if (!("design" in rest)) return hash([sharedHash(shop), rest]);
  const { design: x, ...own } = rest;
  return hash([sharedHash(shop), sharedHash(x.nodes), x.lists, own]);
}
