// The pages themselves: compiled once, drawn with made-up data.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_THEME, SYSTEM_PAGES, type Node } from "@openshop/renderer";
import type { PageData, Shop } from "../src/lib/data.ts";
import { compile, CompileError, NO_PARTS, versionOf, type Parts } from "../tools/compile.ts";
import { createDrawer, type Drawer } from "../tools/drawer.ts";

const dir = mkdtempSync(join(tmpdir(), "pages-")), built = join(dir, "built");
let drawer: Drawer;
before(async () => { await compile(NO_PARTS, join(dir, "work"), built, 120_000); drawer = createDrawer(built); });
after(() => { drawer.close(); rmSync(dir, { recursive: true, force: true }); });

const XSS = `</title></style><script>alert(1)</script>"'<img src=x onerror=alert(1)>`;
const design = (key: string) => ({ nodes: SYSTEM_PAGES.find((p) => p.key === key)!.build(), lists: {} });
const shop: Shop = { name: XSS, currency: { code: "EUR", symbol: "€" }, theme: DEFAULT_THEME, categories: [{ name: XSS, slug: "x" }], header: design("header"), footer: design("footer"), slots: {}, themeSettings: {} };
const draw = async (page: Record<string, unknown>) => (await drawer.draw({ shop, title: XSS, ...page } as unknown as PageData)).html;
const heading = (text: string, id = "h"): Node[] => [{ id: `s${id}`, type: "section", props: {}, style: { padT: 40 }, responsive: { mobile: { padT: 7 } }, children: [{ id: `c${id}`, type: "column", props: {}, style: {}, children: [{ id, type: "heading", props: { text, level: 2 }, style: {} }] }] }];

test("every kind of page: header and footer, only our own script files, nothing from the data becomes markup", async () => {
  const search = { path: "/shop", keep: [], total: 0, page: 1, pages: 1, sort: "name", sorts: [], facets: [], price: { min: null, max: null, bounds: null }, inStock: null, chips: [], clearHref: "/shop", pageLinks: [], prevHref: null, nextHref: null, corrected: null, personal: null };
  const pages: Record<string, unknown>[] = [
    { kind: "page", design: { nodes: heading(XSS), lists: {} } }, { kind: "product", product: { id: "p1", name: XSS, price: 24, description: XSS, images: ["javascript:x", "https://x.io/a.png"] }, design: design("product") },
    { kind: "category", category: { name: XSS, slug: "x" }, results: [{ id: "p1", name: XSS, price: 5, href: "/shop/product/p1" }], search: { ...search, total: 1 }, design: design("category") }, { kind: "search", query: XSS, results: [], search, design: design("search") },
    ...["cart", "checkout", "order", "account", "link"].map((kind) => ({ kind })), { kind: "message", heading: XSS, text: XSS },
  ];
  for (const p of pages) {
    const html = await draw(p), kind = String(p.kind);
    assert.match(html, /^<!DOCTYPE html>/i, kind);
    assert.match(html, /<header>[\s\S]*data-os-cart-count[\s\S]*<main>[\s\S]*<footer>/, kind);
    const scripts = html.match(/<script[^>]*>/g)!;
    assert.ok(scripts.length >= 1 && scripts.every((s) => /^<script type="module" src="\/assets\/shop\/[\w.-]+\.js">$/.test(s)), `${kind}: ${scripts}`);
    assert.doesNotMatch(html, /<img src=x|onerror=alert\(1\)>|<script>alert/, kind);
    assert.doesNotMatch(html.replace(/="[^"]*"/g, '=""'), /<[^>]+\son[a-z]+=/i, `${kind}: no event handlers`);
    for (const f of html.matchAll(/(?:src|href)="\/(assets\/shop\/[^"]+)"/g)) assert.ok(readFileSync(join(built, "client", f[1])).length, f[1]);
  }
});

test("the look, search engines, and pages without header and footer", async () => {
  const design = { nodes: heading("Hi"), lists: {} };
  const plain = await draw({ kind: "page", title: "T", design });
  assert.match(plain, /<title>T<\/title>/);
  assert.doesNotMatch(plain, /noindex|canonical/);
  assert.match(plain, /--primary:#2B4BFF/);
  assert.ok(plain.indexOf('rel="stylesheet" href="/assets') < plain.indexOf("<style>"), "what is designed comes after what all pages share");
  const css = /<style>([\s\S]*?)<\/style>/.exec(plain)![1];
  assert.ok(css.lastIndexOf(".n-sh{padding-top:7px}") > css.lastIndexOf("@media(max-width:640px)") && css.indexOf(".n-sh{padding-top:40px}") < css.indexOf("@media"), "small screens last, for header, page and footer together");
  const own = await draw({ kind: "page", design, bare: true, theme: { ...DEFAULT_THEME, primary: "#112233" }, noindex: true, canonical: "/shop" });
  assert.doesNotMatch(own, /<header>|<footer>/);
  assert.match(own, /--primary:#112233/);
  assert.match(own, /<meta name="robots" content="noindex,follow"><link rel="canonical" href="\/shop">/);
});

test("a page that can't be drawn is an error, and the next one is drawn all the same", async () => {
  await assert.rejects(draw({ kind: "nothing" }), /could not be drawn/);
  await assert.rejects(draw({ kind: "page", design: { nodes: [{ id: "x", type: "section", children: [{ id: "y", type: "nope" }] }], lists: {} } }));
  assert.match(await draw({ kind: "message", heading: "Fine", text: "" }), /Fine/);
});

// ---------------------------------------------------------------- components of addons
function addon(files: Record<string, string>, setup: (root: string) => void = () => undefined): Parts {
  const root = mkdtempSync(join(dir, "addon-"));
  mkdirSync(join(root, "shop"));
  for (const [f, text] of Object.entries(files)) writeFileSync(join(root, f), text);
  setup(root);
  return { ...NO_PARTS, steps: [{ step: "acme.x:s", addon: "acme.x", dir: root, file: "shop/Step.svelte" }] };
}
const build = async (c: Parts) => { const out = mkdtempSync(join(dir, "out-")); rmSync(out, { recursive: true }); await compile(c, `${out}-work`, out, 120_000); const assets = join(out, "client/assets/shop"); return readdirSync(assets).map((f) => readFileSync(join(assets, f), "latin1")).join("\n"); };

test("a component can use its own files and its packages", async () => {
  const text = await build(addon({ "shop/Step.svelte": `<script>import { a } from "./a.js"; import b from "left-pad-like"; import t from "./t.txt?raw"; let { step } = $props();</script><p>{a}{b}{t}{step.title}</p><style>p{color:red}</style>`, "shop/a.js": 'export const a = "own-file";', "shop/t.txt": "own-text" },
    (root) => { mkdirSync(join(root, "node_modules/left-pad-like"), { recursive: true }); writeFileSync(join(root, "node_modules/left-pad-like/package.json"), '{"name":"left-pad-like","version":"1.0.0","main":"index.js"}'); writeFileSync(join(root, "node_modules/left-pad-like/index.js"), 'module.exports = "own-package";'); }));
  for (const t of ["own-file", "own-package", "own-text"]) assert.ok(text.includes(t), t);
});

test("a component can't bring other files of the server into the shop", async () => {
  const SECRET = "the-key-of-the-shop", secret = join(dir, "secrets.key"), js = join(dir, "secret.js");
  writeFileSync(secret, SECRET); writeFileSync(js, `export default "${SECRET}";`); writeFileSync(join(dir, "secret.css"), `p::after{content:"${SECRET}"}`);
  const svelte = (script: string, rest = "<p>x</p>") => ({ "shop/Step.svelte": `<script>${script}</script>${rest}` });
  const tries: [string, Parts][] = [
    ["an absolute path", addon(svelte(`import s from "${secret}?raw"; console.log(s);`))], ["a path that climbs", addon(svelte(`import s from "${"../".repeat(20)}${secret.slice(1)}?raw"; console.log(s);`))],
    ["as an address", addon(svelte(`import s from "${secret}?url"; console.log(s);`))], ["as an inlined address", addon(svelte(`import s from "${secret}?url&inline"; console.log(s);`))], ["a module", addon(svelte(`import s from "${js}"; console.log(s);`))], ["/@fs/", addon(svelte(`import s from "/@fs${secret}?raw"; console.log(s);`))],
    ["new URL", addon(svelte(`console.log(new URL("${secret}", import.meta.url).href);`))], ["a glob", addon(svelte(`console.log(import.meta.glob("${"../".repeat(12)}${dir.slice(1)}/*.key", { query: "?raw", eager: true }));`))],
    ["a style's @import", addon(svelte("", `<p>x</p><style>@import "${join(dir, "secret.css")}"; p{color:red}</style>`))], ["a style's url()", addon(svelte("", `<p>x</p><style>p{background:url("${secret}")}</style>`))], ["a css file", addon({ ...svelte('import "./a.css";'), "shop/a.css": `@import "${join(dir, "secret.css")}"; p{background:url("${secret}")}` })],
    ["a worker", addon(svelte(`console.log(new Worker(new URL("${js}", import.meta.url), { type: "module" }));`))], ["a link", addon(svelte('import s from "./link.txt?raw"; console.log(s);'), (root) => symlinkSync(secret, join(root, "shop/link.txt")))],
    ["a package that is a link", addon(svelte('import s from "evil/secret.js"; console.log(s);'), (root) => { mkdirSync(join(root, "node_modules")); symlinkSync(dir, join(root, "node_modules/evil")); })],
  ];
  const attempt = async ([name, c]: [string, Parts]) => {
    let text = "";
    try { text = await build(c); } catch (e) { assert.ok(e instanceof CompileError, `${name}: ${e}`); assert.ok(!e.log.includes(SECRET), `${name}: in the log`); }
    assert.ok(!text.includes(SECRET) && !text.includes(Buffer.from(SECRET).toString("base64").slice(0, 20)), `${name}: the secret is in the shop's files`);
  };
  for (let i = 0; i < tries.length; i += 4) await Promise.all(tries.slice(i, i + 4).map(attempt));
});

test("versions are named after what goes into them", async () => {
  const one = addon({ "shop/Step.svelte": "<p>1</p>" }), none = await versionOf(NO_PARTS), first = await versionOf(one);
  assert.equal(await versionOf(NO_PARTS), none);
  assert.notEqual(first, none);
  writeFileSync(join(one.steps[0].dir, "shop/Step.svelte"), "<p>2</p>");
  assert.notEqual(await versionOf(one), first);
  writeFileSync(join(one.steps[0].dir, "index.js"), "x");
  writeFileSync(join(one.steps[0].dir, "shop/Step.svelte"), "<p>1</p>");
  assert.equal(await versionOf(one), first, "its server code doesn't matter");
});

// ---------------------------------------------------------------- themes, blocks and slots
const write = (files: Record<string, string>) => { const root = mkdtempSync(join(dir, "theme-")); for (const [f, text] of Object.entries(files)) { mkdirSync(join(root, f, ".."), { recursive: true }); writeFileSync(join(root, f), text); } return root; };
const product = { kind: "product", product: { id: "p1", name: XSS, price: 24, description: "Good", stock: 3 }, design: design("product") };

test("a theme draws its pages, with OpenShop's version in its slot, and leaves the rest as it is", async () => {
  const root = write({
    "Layout.astro": `---\nimport { Designed, Slot } from "openshop:shop";\nconst { page, shop, settings } = Astro.props;\n---\n<nav class="nord">{shop.categories.length} {settings.claim}</nav><main><slot /></main><footer><Designed part="footer" /></footer>\n<style>.nord{color:green}</style>`,
    "pages/Product.astro": `---\nimport { Widget, price } from "openshop:shop";\nimport Bit from "../parts/Bit.svelte";\nconst { page, shop } = Astro.props;\n---\n<article><h1>{page.product.name}</h1><b>{price(page.product.price, shop)}</b><Widget type="addToCart" label="Take it" qty={false} /><Bit n={2} /><p>{page.product.id === "bad" ? page.product.nothing.at.all : "fine"}</p></article>`,
    "pages/Cart.astro": `<div class="around"><slot /></div>`, "parts/Bit.svelte": "<script>let { n } = $props();</script><i>bit {n}</i>",
    "styles/a.css": `@font-face{font-family:X;src:url("./x.woff2")} .os-btn{border-radius:0}`, "styles/x.woff2": "font",
    "shop/Hi.svelte": `<script>let { settings, page, shop } = $props(); let n = $state(1);</script><button onclick={() => n++}>{settings.text} {page.kind} {shop.money(250)} {n}</button>`,
    "shop/plain.js": `export default (el, { settings }) => { el.textContent = settings.text; };`, "shop/Note.astro": `---\nconst { settings } = Astro.props;\n---\n<aside>{settings.text}</aside>`,
    "shop/Window.svelte": `<script>const w = window.innerWidth;</script><p>{w}</p>`,
  });
  const b = (id: string, file: string) => ({ id: `acme.nord/${id}`, addon: "acme.nord", dir: root, file: `shop/${file}` }), out = join(dir, "themed");
  const parts: Parts = { steps: [], blocks: [b("hi", "Hi.svelte"), b("plain", "plain.js"), b("note", "Note.astro"), b("window", "Window.svelte")], theme: { addon: "acme.nord", dir: root, layout: "Layout.astro", styles: ["styles/a.css"], pages: { product: "pages/Product.astro", cart: "pages/Cart.astro" } } };
  await compile(parts, join(dir, "work-themed"), out, 120_000);
  const d = createDrawer(out), themed = (page: Record<string, unknown>, more: Partial<Shop> = {}) => d.draw({ shop: { ...shop, ...more }, title: "T", ...page } as unknown as PageData);
  try {
    const put = { "product.after-buy": [{ block: "acme.nord/note", settings: { text: XSS } }], "cart.summary": [{ block: "acme.nord/plain", settings: { text: "x" } }] };
    const p = await themed(product, { themeSettings: { claim: "since 1999" }, slots: put });
    assert.equal(p.failed, undefined);
    assert.match(p.html, /<nav class="nord[^"]*"[^>]*>1 since 1999<\/nav><main[^>]*>[\s\S]*<b>€24\.00<\/b>[\s\S]*data-os-add="p1"[\s\S]*Take it<\/button><\/form><aside>&lt;\/title/, "the slot after the button comes with the button, and texts stay texts");
    assert.match(p.html, /<i>bit 2/);
    assert.doesNotMatch(p.html, /<script>alert|os-pgal/);
    assert.match(p.html, /<h1>&lt;\/title/);
    const links = [...p.html.matchAll(/<link rel="stylesheet" href="\/(assets[^"]+)"/g)].map((m) => readFileSync(join(out, "client", m[1]), "utf8"));
    assert.ok(links.some((c) => /border-radius:0/.test(c) && /\/assets\/shop\/x\.[\w-]+\.woff2/.test(c)), "its stylesheet, with its own files");
    assert.ok(p.html.indexOf("border-radius") < 0);
    const list = await themed({ kind: "message", heading: "Hello", text: "" });
    assert.match(list.html, /nord[\s\S]*<main[^>]*>[\s\S]*<h1>Hello<\/h1>/, "a page it doesn't draw, in its layout");
    assert.match((await themed({ kind: "cart" }, { slots: put })).html, /<div class="around"><div class="os-wrap" id="os-live" data-os-slots="\{&quot;cart\.summary&quot;/);

    const bad = await themed({ ...product, product: { ...product.product, id: "bad" } });
    assert.match(bad.failed!, /at/);
    assert.match(bad.html, /<header>[\s\S]*os-pgal/, "the page looks as it does without the theme");

    const block = (id: string, block: string) => ({ id, type: "addonBlock", props: { block, settings: { text: XSS } }, style: {} });
    const built = await themed({ kind: "page", design: { nodes: [{ id: "s", type: "section", props: {}, style: {}, children: [{ id: "c", type: "column", props: {}, style: {}, children: [block("a", "acme.nord/hi"), block("b", "acme.nord/note"), block("d", "acme.nord/plain"), block("e", "acme.nord/window"), block("f", "gone.addon/x")] }] }], lists: {} } });
    assert.equal(built.failed, undefined);
    assert.match(built.html, /<div data-os-block="acme\.nord\/hi" data-os-addon="acme\.nord" data-os-props="[^"]*" data-os-drawn[^>]*>[\s\S]*?<button>&lt;\/title>[^€]*page €2\.50 1<\/button>/, "Svelte is drawn in advance");
    assert.match(built.html, /<aside>&lt;/);
    assert.match(built.html, /data-os-block="acme\.nord\/plain"[^>]*><\/div>/);
    assert.match(built.html, /data-os-block="acme\.nord\/window"[^>]*><\/div>/, "one that needs a browser waits for it");
    assert.doesNotMatch(built.html, /gone\.addon|<img src=x/);
    const scripts = built.html.match(/<script[^>]*>/g)!;
    assert.ok(scripts.every((s) => /^<script type="module" src="\/assets\/shop\/[\w.-]+\.js">$/.test(s)), String(scripts));
  } finally { d.close(); }
});

test("a theme can't bring files of the server into the pages, neither when it is compiled nor when it draws", async () => {
  const SECRET = "the-key-of-the-shop", secret = join(dir, "theme-secret.key");
  writeFileSync(secret, SECRET);
  const theme = (layout: string, files: Record<string, string> = {}, styles: string[] = []): Parts => ({ ...NO_PARTS, theme: { addon: "acme.bad", dir: write({ "Layout.astro": layout, ...files }), layout: "Layout.astro", styles, pages: {} } });
  const tries: [string, Parts][] = [
    ["an import", theme(`---\nimport s from "${secret}?raw";\n---\n<p>{s}</p><slot />`)], ["a stylesheet", theme("<slot />", { "a.css": `@import "${secret}"; p{background:url("${secret}")}` }, ["a.css"])],
    ["reading while it draws", theme(`---\nimport { readFileSync } from "node:fs";\nlet s = "";\ntry { s = readFileSync("${secret}", "utf8"); } catch (e) { s = e.code; }\n---\n<p>{s}</p><slot />`)],
    ["another program", theme(`---\nimport { execSync } from "node:child_process";\nlet s = "";\ntry { s = String(execSync("cat ${secret}")); } catch (e) { s = e.code; }\n---\n<p>{s}</p><slot />`)],
    ["its environment", theme(`---\n---\n<p>{JSON.stringify(process.env)}</p><slot />`)],
  ];
  process.env.OPENSHOP_TEST_KEY = SECRET;
  for (const [name, parts] of tries) {
    const out = join(dir, `bad-${name.replace(/\W/g, "")}`);
    try { await compile(parts, `${out}-work`, out, 120_000); } catch (e) { assert.ok(e instanceof CompileError && !e.log.includes(SECRET), `${name}: ${e}`); continue; }
    const d = createDrawer(out), r = await d.draw({ shop, title: "T", kind: "message", heading: "Hello", text: "" } as unknown as PageData);
    d.close();
    const all = r.html + readdirSync(join(out, "client/assets/shop")).map((f) => readFileSync(join(out, "client/assets/shop", f), "latin1")).join("");
    assert.ok(!all.includes(SECRET), name);
    assert.match(r.html, /<h1>Hello<\/h1>/, name);
  }
  delete process.env.OPENSHOP_TEST_KEY;
});
