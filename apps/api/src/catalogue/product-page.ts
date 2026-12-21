// What a product page shows besides the basics: public details, a bundle's contents and savings, the variant
// selector, and the bundles that contain the product. Only visible products and public properties are used (C22).
import type { ProductCard, ProductCtx } from "@openshop/renderer";
import type { AttributeDef, Product, VariantGroup } from "../types.ts";
import { bundleSumCents } from "./bundles.ts";
import { isDeleted, productType, publicSpecs, toCents } from "./model.ts";
import type { Snapshot } from "./search/memory-index.ts";
import { variantSelector } from "./variants.ts";

export const visible = (p: Product | undefined): p is Product => !!p && p.active && !isDeleted(p);
const link = (id: string) => `/shop/product/${id}`;
export const toCard = (p: Product, available: number): ProductCard => ({ id: p.id, name: p.name, price: p.price, image: p.images?.[0], href: link(p.id), ...(available <= 0 ? { soldOut: true } : {}) });

/** The catalogue, arranged so that the pages of thousands of products can be worked out at once. */
export interface CataloguePages {
  byId: Map<string, Product>; available: Map<string, number>; defs: AttributeDef[]; defMap: Map<string, AttributeDef>;
  groups: Map<string, { group: VariantGroup; members: Product[] }>;
  /** Visible bundles that chose to be listed on the pages of what they contain. */
  bundlesOf: Map<string, Product[]>;
}
export function cataloguePages(snap: Snapshot, groups: VariantGroup[]): CataloguePages {
  const byId = new Map(snap.products.map((p) => [p.id, p])), bundlesOf = new Map<string, Product[]>();
  const g = new Map(groups.map((group) => [group.id, { group, members: [] as Product[] }]));
  for (const p of snap.products) {
    if (p.variantGroupId && !isDeleted(p)) g.get(p.variantGroupId)?.members.push(p);
    if (productType(p) !== "bundle" || !visible(p) || !p.bundle || p.bundle.showOnComponents === false || !p.bundle.components.every((c) => byId.has(c.productId))) continue;
    for (const id of new Set(p.bundle.components.map((c) => c.productId))) { const l = bundlesOf.get(id); if (l) l.push(p); else bundlesOf.set(id, [p]); }
  }
  for (const l of bundlesOf.values()) l.sort((a, b) => a.name.localeCompare(b.name));
  return { byId, available: snap.available, defs: snap.defs, defMap: new Map(snap.defs.map((d) => [d.key, d])), groups: g, bundlesOf };
}

export function productPageContext(c: CataloguePages, p: Product): ProductCtx {
  const available = c.available.get(p.id) ?? 0;
  // The page says whether it is sold out. How many are left changes with every order, so the browser asks for that.
  const ctx: ProductCtx = { id: p.id, name: p.name, price: p.price, description: p.description, images: p.images, ...(available <= 0 ? { stock: 0 } : {}) };
  const specs = publicSpecs(p, c.defs, "product");
  if (specs.length) ctx.specs = specs.map(({ label, value }) => ({ label, value }));

  if (productType(p) === "bundle" && p.bundle) {
    const sum = bundleSumCents(p.bundle, c.byId);
    ctx.bundle = {
      components: p.bundle.components.map((x) => {
        const item = c.byId.get(x.productId);
        return { name: item?.name ?? "Product", qty: x.qty, ...(item?.images?.[0] ? { image: item.images[0] } : {}), ...(visible(item) ? { href: link(item.id) } : {}) };
      }),
      // Savings compared with buying separately, in list prices, only for a price set by the owner below the sum.
      ...(p.bundle.priceMode === "manual" && sum !== null && sum > toCents(p.price) ? { savings: (sum - toCents(p.price)) / 100 } : {}),
    };
  }

  const g = p.variantGroupId ? c.groups.get(p.variantGroupId) : undefined;
  if (g) {
    const members = g.members.filter(visible);
    // Only public properties can tell variants apart in the shop (an internal one is never shown, C22).
    const diffs = g.group.differentiators.filter((d) => c.defMap.get(d.key)?.visibility === "public");
    if (members.length >= 2 && diffs.length && members.some((m) => m.id === p.id)) {
      ctx.variants = variantSelector(p, members, diffs, c.defMap, (m) => c.available.get(m.id) ?? 0, g.members).map((line) => ({
        label: line.label,
        badges: line.badges.map((b) => ({ label: b.label, state: b.state, ...(b.productId ? { href: link(b.productId) } : {}), ...(b.soldOut ? { soldOut: true } : {}), ...(b.swatch ? { swatch: b.swatch } : {}) })),
      }));
    }
  }
  // "As seen in these bundles"
  const bundles = productType(p) === "simple" ? c.bundlesOf.get(p.id) ?? [] : [];
  if (bundles.length) ctx.inBundles = bundles.slice(0, 12).map((b) => toCard(b, c.available.get(b.id) ?? 0));
  return ctx;
}
