// What the pages of the shop are given. The server works everything out (prices as listed, links, filters, what is in
// stock) and the pages only show it, so drawing a page needs neither the database nor the network. Nothing here is
// personal: a page is the same for everyone and may be kept by browsers and CDNs.
import type { CategoryRef, Node, ProductCard, ProductCtx, SearchState, Theme } from "@openshop/renderer";

/** Something designed in the page builder, with the products its grids show (by node id). */
export interface Design { nodes: Node[]; lists: Record<string, ProductCard[]> }

export interface Shop {
  name: string;
  currency: { code: string; symbol: string };
  /** The look every page has unless it has one of its own. */
  theme: Theme;
  categories: CategoryRef[];
  header: Design;
  footer: Design;
  /** Addons' blocks that appear by themselves, by place. */
  slots: Record<string, { block: string; settings: Record<string, unknown> }[]>;
  /** What the owner typed in the settings of the theme in use. */
  themeSettings: Record<string, unknown>;
  /** The name of a theme that is only being looked at. */
  preview?: string;
}
/** Places inside the interactive pages: the browser puts the blocks there. */
export const LIVE_SLOTS = ["cart.items", "cart.summary", "checkout.summary", "order.details"] as const;

interface Base {
  shop: Shop; title: string;
  /** A look of its own. */
  theme?: Theme;
  /** Without the shop's header and footer: the design brings its own. */
  bare?: boolean;
  noindex?: boolean; canonical?: string | null;
}
export type PageData = Base & (
  | { kind: "page"; design: Design; /** The front page. */ home?: boolean }
  | { kind: "product"; product: ProductCtx; design: Design }
  | { kind: "category"; category: CategoryRef; results: ProductCard[]; search: SearchState; design: Design }
  | { kind: "search"; query: string; results: ProductCard[]; search: SearchState; design: Design }
  /** Their content is personal, or changes all the time: the browser asks the shop's API for it. */
  | { kind: "cart" | "checkout" | "order" | "account" | "link" }
  | { kind: "message"; heading: string; text: string }
);
export type PageKind = PageData["kind"];
export type PageOf<K extends PageKind> = Extract<PageData, { kind: K }>;
