import { createApp } from "astro/app/entrypoint";
import { blocks } from "./addons/blocks.ts";
import * as theme from "./addons/theme.ts";
import type { PageData } from "./lib/data.ts";

const app = createApp(), others = !!theme.layout || Object.keys(theme.pages).length > 0 || Object.keys(blocks).length > 0;
let said = "";
const tell = console.error;
console.error = (...a) => { said ||= a.map((x) => (x instanceof Error ? x.message : String(x))).join(" "); tell(...a); };

/** Draws one page. Each kind of page has a file in src/pages. `failed`: why it is drawn without the theme and addons' blocks. */
export async function draw(page: PageData): Promise<{ html: string; failed?: string }> {
  const attempt = async (safe: boolean) => {
    said = "";
    const r = await app.render(new Request(`http://shop/${page.kind}`), { locals: { page, ...(safe ? { safe } : {}) } });
    if (r.status !== 200) throw new Error(said ? said.replace(/\s+/g, " ").slice(0, 300) : `The page "${page.kind}" could not be drawn (${r.status})`);
    return r.text();
  };
  try { return { html: await attempt(false) }; }
  catch (e) {
    // A mistake in a theme or an addon shows on some products only. Those look as they do without it.
    if (!others) throw e;
    return { html: await attempt(true), failed: (e as Error).message };
  }
}
