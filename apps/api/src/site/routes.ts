// Hands out the shop's pages: finished files for plain addresses; searches, filters and page numbers are drawn when
// someone asks. Both are the same for everyone, so browsers and CDNs may keep them for a moment.
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { PageData } from "@openshop/storefront/data";
import { recordSearchMiss } from "../catalogue/search-misses.ts";
import type { Params } from "../catalogue/search/params.ts";
import { CONFIG } from "../config.ts";
import { RateLimiter } from "../limiter.ts";
import type { Db } from "../types.ts";
import { isFiltered, message, notFound, pageAt, siteNow } from "./data.ts";
import { previewOf } from "./themes.ts";
import type { Site } from "./site.ts";

/**
 * Scripts only from this address and never written into the page, requests only to this address, and Trusted Types:
 * nothing but Svelte's own templates can turn text into markup.
 */
export const PAGE_CSP = "default-src 'none'; script-src 'self'; connect-src 'self'; require-trusted-types-for 'script'; trusted-types svelte-trusted-html; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' https: data:; form-action 'self'; base-uri 'none'; frame-ancestors 'self'";
const PREPARING = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="refresh" content="3"><meta name="viewport" content="width=device-width"><title>One moment</title><style>body{font:18px/1.6 system-ui;display:grid;place-items:center;min-height:90vh;margin:0;text-align:center}</style></head><body><main><h1>The shop is being prepared</h1><p>This page opens by itself in a few seconds.</p></main></body></html>`;
const TYPES: Record<string, string> = { js: "text/javascript; charset=utf-8", css: "text/css; charset=utf-8", svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", avif: "image/avif", gif: "image/gif", woff2: "font/woff2", woff: "font/woff", json: "application/json" };
/** CDNs may keep a page for a moment; browsers ask each time whether it is still the same, so nobody sees an old one for long. */
const SHORT = `public, max-age=0, s-maxage=${CONFIG.site.cacheSeconds}`, NEVER = "private, no-store";

export function registerSite(app: FastifyInstance, { db, site, secret }: { db: Db; site: Site; secret: string }) {
  const html = (reply: FastifyReply, body: string, code: number, cache: string) => reply.code(code).header("content-security-policy", PAGE_CSP).header("cache-control", cache).type("text/html; charset=utf-8").send(body);
  const draw = async (reply: FastifyReply, data: PageData, code = 200, cache = SHORT) => html(reply, await site.draw(data), code, cache);
  const prepare = (reply: FastifyReply) => html(reply.header("retry-after", "5"), PREPARING, 503, "no-store");

  /** With the theme someone is only looking at. null: nobody is, or what was compiled for it is gone. */
  async function preview(req: FastifyRequest, reply: FastifyReply, address: string, params: Params = {}): Promise<FastifyReply | null> {
    const p = await previewOf(req, db, secret);
    if (!p) return null;
    const now = await siteNow(db, false, { theme: p.theme, look: p.look }), found = await pageAt(now, address, params), body = await site.drawPreview(p.version, (found?.data ?? notFound(now)));
    return body === null ? null : html(reply, body, found ? 200 : 404, NEVER);
  }

  /** The page at an address, from its file if there is one. */
  async function page(req: FastifyRequest, reply: FastifyReply, address: string, opts: { cache?: string; code?: number } = {}): Promise<FastifyReply> {
    const { cache = SHORT, code = 200 } = opts;
    // Whatever was typed: an address that can't be one never gets near the files.
    if (!/^\/[A-Za-z0-9/_-]{0,200}$/.test(address)) return page(req, reply, "/404", { code: 404, cache: "no-store" });
    if (req.headers.cookie?.includes("os-preview=")) { const p = await preview(req, reply, address); if (p) return p; }
    const file = await site.file(address);
    if (file === "preparing") return prepare(reply);
    if (!file) {
      // Made a moment ago and not a file yet, or nothing is made in advance.
      const now = await siteNow(db), p = await pageAt(now, address);
      return p ? draw(reply, p.data, code, cache) : draw(reply, notFound(now), 404, "no-store");
    }
    const s = await stat(file), etag = `"${s.size.toString(36)}-${Math.round(s.mtimeMs).toString(36)}"`;
    reply.header("content-security-policy", PAGE_CSP).header("cache-control", cache).header("etag", etag);
    if (code === 200 && req.headers["if-none-match"]?.includes(etag)) return reply.code(304).send();
    return reply.code(code).type("text/html; charset=utf-8").send(createReadStream(file));
  }

  // Searching costs CPU, so each visitor (IP) has a budget of requests (C13).
  const searches = new RateLimiter(CONFIG.search.rateBurst, CONFIG.search.ratePerSecond);
  async function list(req: FastifyRequest<{ Querystring: Params }>, reply: FastifyReply, address: string) {
    if (!isFiltered(req.query)) return page(req, reply, address);
    if (req.headers.cookie?.includes("os-preview=")) { const p = await preview(req, reply, address, req.query); if (p) return p; }
    if ((await site.file(address)) === "preparing") return prepare(reply);
    const now = await siteNow(db);
    if (!searches.take(req.ip)) return draw(reply, message(now, "Too many searches", "Please wait a moment and try again."), 429, "no-store");
    const p = await pageAt(now, address, req.query);
    if (!p) return draw(reply, notFound(now), 404, "no-store");
    if (p.miss) void recordSearchMiss(db, p.miss, req.ip);
    return draw(reply, p.data);
  }

  app.get("/", async (req, reply) => {
    const file = await site.file("/");
    if (!file && !(await db.pages.count({ slug: "home", system: null }))) return reply.redirect("/shop");
    return page(req, reply, "/");
  });
  app.get<{ Params: { slug: string } }>("/s/:slug", (req, reply) => page(req, reply, `/s/${req.params.slug}`));
  app.get<{ Querystring: Params }>("/shop", async (req, reply) => {
    const { category } = req.query;
    if (typeof category === "string" && /^[a-z0-9-]{1,80}$/.test(category) && Object.keys(req.query).length === 1) return reply.redirect(`/shop/category/${category}`, 302);
    return list(req, reply, "/shop");
  });
  app.get<{ Params: { slug: string }; Querystring: Params }>("/shop/category/:slug", (req, reply) => list(req, reply, `/shop/category/${req.params.slug}`));
  app.get<{ Querystring: Params }>("/search", (req, reply) => list(req, reply, "/search"));
  app.get<{ Params: { id: string } }>("/shop/product/:id", (req, reply) => page(req, reply, `/shop/product/${req.params.id}`));
  for (const p of ["/shop/cart", "/shop/checkout", "/shop/account"]) app.get(p, (req, reply) => page(req, reply, p));
  // Whoever has these addresses may see what they are for: they aren't kept, nor told to other sites.
  const hidden = (address: string) => (req: FastifyRequest, reply: FastifyReply) => page(req, reply.header("referrer-policy", "no-referrer"), address, { cache: NEVER });
  app.get("/shop/order/:id", hidden("/shop/order"));
  app.get("/shop/account/activate/:token", hidden("/shop/account/link"));
  app.get("/shop/account/reset/:token", hidden("/shop/account/link"));

  // Scripts and styles have a new name whenever they change.
  app.get<{ Params: { name: string } }>("/assets/shop/:name", async (req, reply) => {
    const { name } = req.params, type = TYPES[name.split(".").pop() ?? ""], file = site.assetFile(name);
    if (!/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,200}$/.test(name) || !type || !(await stat(file).catch(() => null))?.isFile()) return reply.code(404).send({ error: "not found" });
    if (type === TYPES.svg) reply.header("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    return reply.header("cache-control", "public, max-age=31536000, immutable").type(type).send(createReadStream(file));
  });

  app.setNotFoundHandler(async (req, reply) => {
    if (req.method !== "GET" || /^\/(api|assets|uploads)\//.test(req.url) || !req.headers.accept?.includes("text/html")) return reply.code(404).send({ error: "not found" });
    return page(req, reply, "/404", { code: 404, cache: "no-store" });
  });

  app.addHook("onReady", () => site.start());
  app.addHook("onClose", () => site.close());
}

/** For the backoffice: whether visitors have the newest pages. */
export function registerSiteAdmin(admin: FastifyInstance, { site }: { site: Site }) {
  const perm = { config: { perm: "pages.manage" as const } };
  admin.get("/api/site", perm, async () => site.status());
  /** Publishes everything again, for example after whatever made it fail is repaired. */
  admin.post("/api/site/publish", perm, async () => { site.publishNow(); await site.settled(); return site.status(); });
}
