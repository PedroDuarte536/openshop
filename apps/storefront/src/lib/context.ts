import type { RenderContext } from "@openshop/renderer";
import type { PageData } from "./data.ts";

/** What the widgets of the page builder are filled with on this page. */
export function contextOf(page: PageData): RenderContext {
  const all = { shopName: page.shop.name, categories: page.shop.categories };
  switch (page.kind) {
    case "product": return { ...all, product: page.product };
    case "category": return { ...all, category: page.category, results: page.results, search: page.search };
    case "search": return { ...all, query: page.query, results: page.results, search: page.search };
    default: return all;
  }
}

/** What an addon's block is told about the page it is on. */
export function blockPage(page: PageData) {
  return {
    kind: page.kind,
    ...(page.kind === "product" ? { product: { id: page.product.id, name: page.product.name, price: page.product.price } } : {}),
    ...(page.kind === "category" ? { category: page.category } : {}),
  };
}

/** JSON for an attribute, without anything that looks like markup, whoever reads it. */
export const asAttribute = (v: unknown) => JSON.stringify(v).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e");
