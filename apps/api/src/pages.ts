// The designs made in the page builder: the shop's own pages, and the essential ones every shop has (header, footer,
// product, category, search). How they become the pages visitors see is in src/site.
import { SYSTEM_PAGES, normalizeDoc, type Node } from "@openshop/renderer";
import { cleanLook } from "./settings.ts";
import type { Db, Page } from "./types.ts";

export interface PageInput { slug: string; title: string; theme?: unknown; layout?: Page["layout"]; nodes: unknown[] }

/** Validates and cleans a design, so that what is stored can be shown. Throws when its structure is wrong. */
export function cleanPage(b: PageInput): Pick<Page, "slug" | "title" | "theme" | "layout" | "nodes"> {
  const doc = normalizeDoc({ title: b.title, nodes: b.nodes });
  return { slug: b.slug, title: doc.title, theme: b.theme ? cleanLook(b.theme) : null, layout: b.layout ?? "shop", nodes: doc.nodes };
}

export function collect(nodes: Node[], type: string, out: Node[] = []): Node[] {
  for (const n of nodes) { if (n.type === type) out.push(n); if (n.children) collect(n.children, type, out); }
  return out;
}

const ensured = new WeakMap<Db, Promise<void>>();
/** The essential pages always exist: they are made from templates the first time they are needed. */
export function ensureSystemPages(db: Db): Promise<void> {
  let p = ensured.get(db);
  if (!p) {
    p = (async () => {
      for (const sp of SYSTEM_PAGES) if (!(await db.pages.count({ system: sp.key }))) await db.pages.insert({ ...cleanPage({ slug: `system-${sp.key}`, title: sp.name, nodes: sp.build() }), system: sp.key });
    })();
    ensured.set(db, p);
    p.catch(() => ensured.delete(db));
  }
  return p;
}
