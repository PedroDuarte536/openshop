// The shop's pages as files: compiled, published, replaced when something changes, and kept when something is wrong.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type DataStore } from "@openshop/db";
import { memoryStore } from "./store.ts";
import { addonFiles, b64, zip } from "./addon-helpers.ts";
import { make } from "./catalogue-helpers.ts";
import { openDb, type Page } from "../src/types.ts";

const apps: { close(): Promise<unknown> }[] = [];
after(() => Promise.all(apps.map((a) => a.close())));
const cache = join(tmpdir(), "openshop-site");
// Compiling takes seconds: done once here, if no other test has, and copied.
{ const c = await make(); await c.app.inject({ url: "/shop" }); await c.app.close(); }
async function setup(opts: object = {}, store?: DataStore, publish = true) {
  const dir = mkdtempSync(join(tmpdir(), "site-"));
  for (const f of ["builds", "assets"]) cpSync(join(cache, f), join(dir, f), { recursive: true });
  const c = await make({ site: { dir, publish }, addons: { dir: join(dir, "addons"), npm: { blocked: [], audit: "off" }, secrets: { key: "a-test-key-that-is-long-enough", file: "unused" } }, ...opts }, store);
  apps.push(c.app);
  const get = (url: string, headers: Record<string, string> = {}) => c.app.inject({ url, headers });
  const status = async () => (await c.api("GET", "/api/site")).json();
  const published = async () => { for (let i = 0; i < 1200; i++) { const s = await status(); if (s.state !== "publishing") return s; await new Promise((r) => setTimeout(r, 50)); } throw new Error("not published"); };
  /** The files of the version visitors get. */
  const live = () => join(dir, "pages", JSON.parse(readFileSync(join(dir, "live.json"), "utf8")).version);
  return { ...c, dir, get, status, published, live };
}
const heading = (text: string) => [{ id: "s1", type: "section", children: [{ id: "c1", type: "column", children: [{ id: "h1", type: "heading", props: { text } }] }] }];

test("publishing: one file per page, only what looks different is written again, what is gone goes", async () => {
  const c = await setup();
  const s = await c.published();
  assert.deepEqual([s.state, s.error, s.problems], ["published", null, []]);
  const mugs = (await c.api("POST", "/api/categories", { name: "Mugs", slug: "mugs" })).json();
  const mug = await c.product({ name: "Mug", price: 24, stock: 2, categoryId: mugs.id }), bowl = await c.product({ name: "Bowl", price: 30, stock: 5 });
  const saved = (await c.api("POST", "/api/pages", { slug: "about", title: "About us", nodes: heading("Hello") })).json();
  // Saving a page answers when visitors can see it.
  assert.match((await c.get("/s/about")).body, /Hello[\s\S]*<\/h2>/);
  await c.published();
  const file = (p: string) => join(c.live(), p), at = (p: string) => statSync(file(p)).mtimeMs;
  for (const p of ["shop.html", "search.html", "404.html", "s/about.html", "shop/cart.html", "shop/category/mugs.html", `shop/product/${mug.id}.html`]) assert.ok(existsSync(file(p)), p);

  const before = { mug: at(`shop/product/${mug.id}.html`), bowl: at(`shop/product/${bowl.id}.html`), mugs: at("shop/category/mugs.html"), cart: at("shop/cart.html") };
  await c.api("PATCH", `/api/products/${mug.id}`, { description: "Holds tea" });
  await c.published();
  assert.match((await c.get(`/shop/product/${mug.id}`)).body, /Holds tea/);
  assert.ok(at(`shop/product/${mug.id}.html`) > before.mug);
  assert.deepEqual([at(`shop/product/${bowl.id}.html`), at("shop/category/mugs.html"), at("shop/cart.html")], [before.bowl, before.mugs, before.cart], "pages that look the same aren't touched");

  // The look is on every page; the name is too.
  await c.api("PUT", "/api/look", { theme: { primary: "#0F766E" } });
  await c.api("PATCH", "/api/settings", { name: "Maison Dune", currency: "GBP" });
  await c.published();
  const cart = (await c.get("/shop/cart")).body;
  assert.match(cart, /--primary:#0F766E/);
  assert.match(cart, /<title>Your cart · Maison Dune<\/title><meta name="os-currency" content="£">/);
  assert.match((await c.get(`/shop/product/${mug.id}`)).body, /£24\.00/);

  await c.api("DELETE", `/api/pages/${saved.id}`);
  await c.api("PATCH", `/api/products/${mug.id}`, { active: false });
  await c.published();
  assert.deepEqual([existsSync(file("s/about.html")), existsSync(file(`shop/product/${mug.id}.html`))], [false, false]);
  const gone = await c.get(`/shop/product/${mug.id}`, { accept: "text/html" });
  assert.deepEqual([gone.statusCode, gone.headers["cache-control"], /Page not found/.test(gone.body)], [404, "no-store", true]);
  assert.doesNotMatch((await c.get("/shop")).body, />Mug</);
});

test("pages are served from their file, may be kept by browsers, and no address leads to another file", async () => {
  const c = await setup();
  await c.published();
  const r = await c.get("/shop");
  assert.deepEqual([r.statusCode, r.headers["cache-control"], r.body], [200, "public, max-age=0, s-maxage=60", readFileSync(join(c.live(), "shop.html"), "utf8")]);
  assert.equal((await c.get("/shop", { "if-none-match": String(r.headers.etag) })).statusCode, 304);
  assert.equal((await c.get("/shop?utm_source=mail")).headers.etag, r.headers.etag, "a campaign's parameters mean the plain page");
  assert.equal((await c.get("/shop?sort=name")).headers.etag, undefined, "sorted: drawn when someone asks");
  writeFileSync(join(c.dir, "secret.html"), "secret");
  for (const url of ["/shop/product/..%2F..%2F..%2Fsecret", "/s/..%2F..%2F..%2Fsecret", "/shop/order/..%2F..", "/s/%2e%2e%2fshop", "/s/index.json%00"]) { const x = await c.get(url); assert.ok(!/secret/.test(x.body) && [404, 200].includes(x.statusCode), url); }
  assert.equal((await c.get("/s/..%2F..%2F..%2Fsecret")).statusCode, 404);
  // Everything a page loads comes from here, has a name of its own and can be kept for good.
  const links = [...r.body.matchAll(/(?:src|href)="(\/assets\/shop\/[^"]+)"/g)].map((m) => m[1]);
  assert.ok(links.length >= 2);
  for (const l of links) { const a = await c.get(l); assert.deepEqual([a.statusCode, a.headers["cache-control"]], [200, "public, max-age=31536000, immutable"], l); }
  for (const url of ["/assets/shop/nope.js", "/assets/shop/..%2Flive.json", "/assets/shop/.lock", "/assets/shop.js"]) assert.equal((await c.get(url)).statusCode, 404, url);
  for (const [url, headers, type] of [["/nowhere", { accept: "text/html" }, /html/], ["/nowhere", {}, /json/], ["/api/nowhere", { accept: "text/html" }, /json/]] as const) { const x = await c.get(url, headers); assert.equal(x.statusCode, 404); assert.match(String(x.headers["content-type"]), type); }
});

test("an addon's own step is compiled into the checkout; one that can't be compiled changes nothing for visitors", async () => {
  const c = await setup();
  await c.published();
  const first = c.live();
  const code = "export default { checkout: () => ({ steps: { map: { data: { points: 3 } } } }) };";
  const man = (version: string) => ({ version, capabilities: { checkout: ["steps"], storefront: ["blocks"] }, checkout: { steps: [{ id: "map", title: "Pick a point", component: "shop/Map.svelte" }] } });
  const install = async (version: string, svelte: string) => {
    const z = b64(zip(addonFiles(man(version), { "index.js": code, "shop/Map.svelte": svelte, "shop/text.js": 'export const text = "component-of-acme";' })));
    const r = await c.api("POST", "/api/addons", { zip: z, accept: ["storefront:blocks"] });
    assert.ok(r.statusCode < 300, r.body);
    return c.published();
  };
  const good = `<script>import { text } from "./text.js"; let { step, submit } = $props();</script><button onclick={() => submit({ point: 1 })}>{text} {step.data.points}</button>`;
  const s = await install("1.0.0", good);
  assert.deepEqual([s.state, s.error], ["published", null]);
  const second = c.live();
  assert.notEqual(second, first, "another version of the pages");
  const scripts = readdirSync(join(c.dir, "assets")).filter((f) => readFileSync(join(c.dir, "assets", f), "utf8").includes("component-of-acme"));
  assert.equal(scripts.length, 1, "in a file of its own, loaded when the step is shown");
  assert.match((await c.get("/shop/checkout")).body, /<script type="module" src="\/assets\/shop\//);
  assert.equal((await c.app.inject({ url: "/api/shop/checkout" })).json().steps[2].component, true);

  const broken = await install("1.0.1", "<script>let { step } = $props(</script><p>{step}</p>");
  assert.equal(broken.state, "failed");
  assert.match(broken.error.message, /^acme\.parcel\/shop\/Map\.svelte:1:\d+ Unexpected token/);
  assert.ok(!broken.error.message.includes(c.dir), "without the server's folders");
  assert.equal(c.live(), second, "visitors keep the version that works");
  // ...and still get new content.
  await c.product({ name: "Teapot", price: 50, stock: 1 });
  await c.published();
  assert.match((await c.get("/shop")).body, /Teapot/);
  assert.equal((await c.status()).state, "failed", "the owner goes on seeing it");

  // Turned off, its component isn't part of the pages any more, and everything is right again.
  await c.api("POST", "/api/addons/acme.parcel/disable", {});
  assert.deepEqual([(await c.published()).state, c.live()], ["published", first]);
});

test("before anything is published, visitors are asked to wait; another server's changes are noticed", async () => {
  const store = memoryStore(), a = await setup({}, store), b = await setup({}, store);
  await Promise.all([a.published(), b.published()]);
  await a.product({ name: "Shared", price: 10, stock: 1 });
  for (let i = 0; i < 300 && !/Shared/.test((await b.get("/shop")).body); i++) await new Promise((r) => setTimeout(r, 50));
  assert.match((await b.get("/shop")).body, /Shared/);
  await a.api("PATCH", "/api/settings", { name: "Renamed" });
  for (let i = 0; i < 300 && !/Renamed/.test((await b.get("/shop")).body); i++) await new Promise((r) => setTimeout(r, 50));
  assert.match((await b.get("/shop")).body, /Renamed/);

  const dir = mkdtempSync(join(tmpdir(), "site-"));
  mkdirSync(join(dir, ".lock"));
  const waiting = await make({ site: { dir, publish: true } });
  apps.push(waiting.app);
  const r = await waiting.app.inject({ url: "/shop" });
  assert.deepEqual([r.statusCode, r.headers["retry-after"], /being prepared/.test(r.body)], [503, "5", true]);
  assert.equal((await waiting.app.inject({ url: "/shop?sort=name" })).statusCode, 503);
});

test("upgrade: the front page's header, footer, colours and name become the shop's; pages that differ stay as they were", async () => {
  const store = memoryStore(), db = openDb(store);
  const w = (id: string, type: string, props: object) => ({ id, type, props, style: {} });
  const sec = (id: string, ...children: object[]) => ({ id, type: "section", props: {}, style: {}, children: [{ id: `${id}c`, type: "column", props: {}, style: {}, children }] });
  const header = (n: string) => sec(`h${n}`, w(`b${n}`, "heading", { text: "Maison Dune", level: 4 }), w(`l${n}`, "button", { label: "Cart", href: "/shop/cart" }));
  const footer = (n: string) => sec(`f${n}`, w(`t${n}`, "text", { text: "© 2026 Maison Dune" }));
  const theme = { primary: "#2F6B4F", text: "#14201A", bg: "#FFFFFF", surface: "#EFF4F0", accent: "#C6F432", font: "editorial", radius: 14, currency: "$" };
  const page = (slug: string, nodes: object[], over: object = {}) => db.pages.insert({ slug, title: slug, theme, nodes, html: "<html>old</html>", system: null, ...over } as unknown as Page);
  await page("home", [header("1"), sec("x1", w("w1", "heading", { text: "Welcome", level: 1 })), footer("1")]);
  await page("about", [header("2"), sec("x2", w("w2", "heading", { text: "About", level: 1 })), footer("2")]);
  await page("launch", [sec("x3", w("w3", "heading", { text: "Launch", level: 1 }))], { theme: { ...theme, primary: "#FF0000" } });
  await page("system-product", [header("4"), sec("x4", w("w4", "productTitle", {})), footer("4")], { system: "product" });
  await db.carts.insert({ items: [] });
  const c = await setup({}, store, false);
  await c.app.ready();
  const settings = (await c.api("GET", "/api/settings")).json();
  assert.deepEqual([settings.name, settings.currency, settings.currencySymbol], ["Maison Dune", "USD", "$"]);
  const pages = new Map((await db.pages.find({})).map((p) => [p.slug, p]));
  const of = (slug: string) => { const p = pages.get(slug)!; return [p.layout, p.nodes.length, p.theme?.primary ?? null]; };
  assert.deepEqual([of("home"), of("about"), of("launch"), of("system-product")], [["shop", 1, null], ["shop", 1, null], ["bare", 1, "#FF0000"], ["shop", 1, null]]);
  const about = (await c.get("/s/about")).body;
  assert.equal(about.match(/Maison Dune<\/h4>/g)?.length, 1, "one header");
  assert.match(about, /<header>[\s\S]*Cart[\s\S]*<main>[\s\S]*About[\s\S]*<footer>[\s\S]*©/);
  assert.match(about, /--primary:#2F6B4F/);
  const launch = (await c.get("/s/launch")).body;
  assert.doesNotMatch(launch, /<header>|©/);
  assert.match(launch, /--primary:#FF0000/);
  assert.match((await c.get("/shop/cart")).body, /<header>[\s\S]*Maison Dune[\s\S]*data-os-cart-count/, "the cart has the same header, and its link to the cart counts");
  assert.ok((await db.carts.find({}))[0].updatedAt);
  // Once: what the owner changes later isn't changed back.
  await c.api("PATCH", "/api/settings", { name: "Dune" });
  const again = await setup({}, store, false);
  assert.equal((await again.api("GET", "/api/settings")).json().name, "Dune");
});
