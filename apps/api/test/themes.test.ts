// Themes, blocks and slots with real addons: installed through the API, compiled, and asked for like a visitor does.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addonFiles, b64, zip, type Files } from "./addon-helpers.ts";
import { addonShop } from "./addon-shop.ts";
import { signedInCustomer } from "./catalogue-helpers.ts";
import { visitor } from "./shop-helpers.ts";

type Shop = Awaited<ReturnType<typeof addonShop>>;
const NORD = { id: "acme.nord", type: "theme", name: "Nord", main: undefined, openshop: "^0.2.3", settings: "settings.json", theme: { layout: "Layout.astro", styles: ["nord.css"], pages: { product: "Product.astro" }, look: { primary: "#0a7a5c", radius: 2 } } };
const FILES: Files = {
  "settings.json": JSON.stringify({ type: "object", properties: { claim: { type: "string", title: "Claim", default: "Since 1999" } } }),
  "Layout.astro": `---\nconst { shop, settings } = Astro.props;\n---\n<nav class="nord">{shop.name}: {settings.claim}</nav><main><slot /></main>`,
  "Product.astro": `---\nimport { Widget } from "openshop:shop";\nconst { page } = Astro.props;\nif (page.product.name === "Odd") throw new Error("I don't know odd things");\n---\n<h1>Nord {page.product.name}</h1><Widget type="addToCart" />`, "nord.css": ".nord{color:teal}",
};
const theme = (over: object = {}, files: Files = {}) => { const all = addonFiles({ ...NORD, ...over }, { ...FILES, ...files }); delete all["index.js"]; return b64(zip(all)); };
const installTheme = async (c: Shop, z = theme()) => c.api("POST", "/api/addons", { zip: z, accept: ["theme"] });
const html = async (c: Shop, url: string, cookie = "") => { const r = await c.app.inject({ url, headers: { accept: "text/html", ...(cookie ? { cookie } : {}) } }); return r.body; };
const themes = async (c: Shop) => (await c.api("GET", "/api/themes")).json();
const use = (c: Shop, body: object) => c.api("PUT", "/api/themes/current", body);

test("a theme: installed, looked at, used with its colours, and back again", async () => {
  const c = await addonShop(), p = await c.product({ name: "Vase", price: 20 }), page = `/shop/product/${p.id}`;
  const refused = await c.api("POST", "/api/addons", { zip: theme() });
  assert.deepEqual([refused.statusCode, refused.json().risks.map((r: { id: string }) => r.id)], [409, ["theme"]], "it runs in customers' browsers, and the owner has to know");
  const made = await installTheme(c);
  assert.deepEqual([made.statusCode, made.json().status, made.json().enabled], [201, "installed", false]);
  assert.doesNotMatch(await html(c, page), /Nord/, "installing changes nothing");
  const t = await themes(c);
  assert.deepEqual([t.current, t.before, t.items[0].name, t.items[0].inUse, t.items[0].draws, t.items[0].look.primary], [null, null, "Nord", false, { layout: true, pages: ["product"] }, "#0a7a5c"]);

  // Only whoever has the link sees it, and nothing of it is kept.
  const link = (await c.api("POST", "/api/themes/preview", { id: "acme.nord", look: true })).json().path, opened = await c.app.inject({ url: link }), cookie = String(opened.headers["set-cookie"]).split(";")[0];
  assert.deepEqual([opened.statusCode, opened.headers.location], [302, "/"]);
  const seen = await c.app.inject({ url: page, headers: { cookie } });
  assert.match(seen.body, /class="nord"[^>]*>Your shop: Since 1999[\s\S]*<h1>Nord Vase<\/h1>[\s\S]*data-os-add[\s\S]*Preview of <b>Nord<\/b>/);
  assert.match(seen.body, /--primary:#0a7a5c/);
  assert.equal(seen.headers["cache-control"], "private, no-store");
  assert.match(await html(c, "/shop?sort=price", cookie), /class="nord"/, "also what is drawn on request");
  assert.doesNotMatch(await html(c, page), /Nord|0a7a5c|os-preview"/);
  for (const bad of ["os-preview=nonsense-nonsense-nonsense", `${cookie.slice(0, -3)}xyz`]) assert.doesNotMatch(await html(c, page, bad), /Nord/);
  assert.match(String((await c.app.inject({ url: "/shop-preview/end", headers: { cookie } })).headers["set-cookie"]), /Max-Age=0/);

  const on = await use(c, { id: "acme.nord", look: true });
  assert.deepEqual([on.statusCode, on.json().current, on.json().before.id, on.json().before.name], [200, "acme.nord", null, null]);
  assert.match(await html(c, page), /Nord Vase/);
  assert.match(await html(c, "/shop"), /class="nord"[\s\S]*data-os-filters/, "what it doesn't draw is OpenShop's, inside its layout");
  assert.match(await html(c, "/shop/cart"), /class="nord"[\s\S]*id="os-live"/);
  assert.match(await html(c, "/shop"), /--primary:#0a7a5c/);
  const settings = (await c.api("GET", "/api/addons/acme.nord/settings")).json();
  assert.equal((await c.api("PUT", "/api/addons/acme.nord/settings", { values: { claim: "Hand made" }, version: settings.version })).statusCode, 200);
  assert.match(await html(c, "/shop"), /Your shop: Hand made/);

  const back = await use(c, { back: true });
  assert.deepEqual([back.json().current, back.json().before.id], [null, "acme.nord"]);
  assert.doesNotMatch(await html(c, "/shop"), /class="nord"|0a7a5c/, "the colours from before, too");
  assert.match((await use(c, { back: true })).json().current, /nord/, "and forth");
  assert.equal((await c.api("POST", "/api/addons/acme.nord/disable")).json().addon.status, "installed");
  assert.doesNotMatch(await html(c, "/shop"), /class="nord"/);
  await use(c, { id: "acme.nord" });
  await c.api("DELETE", "/api/addons/acme.nord");
  assert.doesNotMatch(await html(c, "/shop"), /class="nord"/, "removed while in use");
  assert.deepEqual([(await themes(c)).current, (await themes(c)).items], [null, []]);
  assert.equal((await use(c, { id: "acme.nord" })).statusCode, 404);
});

test("a theme with mistakes is never used, and one with a mistake on one page doesn't lose it", async () => {
  const c = await addonShop(), p = await c.product({ name: "Vase", price: 20 }), odd = await c.product({ name: "Odd", price: 20 });
  assert.equal((await installTheme(c, theme({}, { "Layout.astro": "---\nconst x = ;\n---\n<slot />" }))).statusCode, 201);
  for (const r of [await c.api("POST", "/api/themes/preview", { id: "acme.nord" }), await use(c, { id: "acme.nord" })]) assert.deepEqual([r.statusCode, r.json().code, r.json().issues.length], [422, "theme_failed", 1], r.body);
  assert.equal((await themes(c)).current, null);
  assert.match(await html(c, `/shop/product/${p.id}`), /data-os-add/);

  assert.equal((await installTheme(c)).json().manifest.version, "1.0.0", "installed again, repaired");
  assert.equal((await use(c, { id: "acme.nord" })).statusCode, 200);
  assert.match(await html(c, `/shop/product/${p.id}`), /Nord Vase/);
  assert.match(await html(c, `/shop/product/${odd.id}`), /<header>[\s\S]*data-os-add/, "looks as it does without the theme");
  // A new version with a mistake: the one in use stays, and nothing is installed.
  const broken = await installTheme(c, theme({ version: "1.1.0" }, { "Product.astro": "---\nimport x from './nope.astro';\n---\n{x}" }));
  assert.deepEqual([broken.statusCode, broken.json().code, (await c.api("GET", "/api/addons/acme.nord")).json().manifest.version], [422, "theme_failed", "1.0.0"]);
  assert.match(await html(c, `/shop/product/${p.id}`), /Nord Vase/);
  assert.equal((await installTheme(c, theme({ version: "1.1.0" }, { "Product.astro": "<h1>New</h1>" }))).statusCode, 200);
  assert.match(await html(c, `/shop/product/${p.id}`), /<h1>New<\/h1>/);
});

test("one theme at a time, and only themes", async () => {
  const c = await addonShop();
  await installTheme(c); await installTheme(c, theme({ id: "acme.two", name: "Two" }));
  await c.install("export default {};", { id: "acme.plain", name: "Plain" });
  await use(c, { id: "acme.nord" });
  const r = (await use(c, { id: "acme.two" })).json();
  assert.deepEqual([r.current, r.before.name, (await c.db.addons.find({ enabled: true })).map((a) => a.id).sort()], ["acme.two", "Nord", ["acme.plain", "acme.two"]]);
  assert.equal((await use(c, { id: "acme.plain" })).statusCode, 409);
  assert.equal((await use(c, {})).statusCode, 400);
  await c.api("DELETE", "/api/addons/acme.nord");
  assert.equal((await themes(c)).before, null, "no way back to what is gone");
});

const BLOCKS = {
  id: "acme.extras", name: "Extras", openshop: "^0.2.3", capabilities: { storefront: ["blocks", "actions"], data: ["customers.read"] },
  storefront: {
    blocks: [{ id: "note", title: "Note", component: "shop/Note.astro", settings: { required: ["text"], properties: { text: { type: "string", title: "Text", maxLength: 20 } } } }, { id: "stars", title: "Stars", component: "shop/stars.js" }],
    slots: [{ slot: "product.after-buy", block: "stars" }, { slot: "page.bottom", block: "note", settings: { text: "By Extras" } }, { slot: "cart.summary", block: "stars" }], actions: ["rate", "who"],
  },
};
const CODE = `export default { shopActions: { async rate(ctx, n) { if (n > 5) throw new Error("Five at most"); return { n, twice: n * 2 }; }, async who(ctx, _, v) { return v; }, async secret() { return "x"; } } };`;
const SHOP = { "shop/Note.astro": "---\nconst { settings } = Astro.props;\n---\n<aside>{settings.text}</aside>", "shop/stars.js": "export default (el) => { el.textContent = 'stars'; };" };
const section = (...kids: object[]) => [{ id: "s", type: "section", props: {}, style: {}, children: [{ id: "c", type: "column", props: {}, style: {}, children: kids }] }];
const note = (settings: object, id = "n1", block = "acme.extras/note") => ({ id, type: "addonBlock", props: { block, settings }, style: {} });

test("blocks on pages and in their places: checked, turned off, and gone with their addon", async () => {
  const c = await addonShop(), p = await c.product({ name: "Vase", price: 20 });
  await c.install(CODE, BLOCKS, SHOP);
  const listed = (await c.api("GET", "/api/blocks")).json();
  assert.deepEqual(listed.map((b: { id: string; addon: string; fields: object[] }) => [b.id, b.addon, b.fields.length]), [["acme.extras/note", "Extras", 1], ["acme.extras/stars", "Extras", 0]]);
  const save = (nodes: object[]) => c.api("POST", "/api/pages", { slug: `p${Math.random().toString(36).slice(2, 8)}`, title: "P", nodes });
  for (const [settings, says] of [[{}, /Note: Text is required/], [{ text: "x".repeat(21) }, /at most 20/]] as const) { const r = await save(section(note(settings))); assert.equal(r.statusCode, 400); assert.match(r.json().error, says); }
  const made = (await save(section(note({ text: "Hello", old: 1 }), note({}, "n2", "gone.addon/x")))).json();
  assert.deepEqual(made.nodes[0].children[0].children.map((n: { props: object }) => n.props), [{ block: "acme.extras/note", settings: { text: "Hello" } }, { block: "gone.addon/x", settings: {} }], "what the block doesn't know goes; a block whose addon is gone stays");
  const page = `/s/${made.slug}`, product = `/shop/product/${p.id}`;
  assert.match(await html(c, page), /<aside>Hello<\/aside>[\s\S]*<aside>By Extras<\/aside>/);
  assert.match(await html(c, product), /data-os-add="[^"]+"[\s\S]*?<\/form><div data-os-block="acme\.extras\/stars"/);
  assert.match(await html(c, "/shop/cart"), /data-os-slots="\{&quot;cart\.summary/);
  const off = (await c.api("PUT", "/api/addons/acme.extras/slots", { off: ["page.bottom/note", "nope/x"] })).json();
  assert.deepEqual(off.slotsOff, ["page.bottom/note"]);
  assert.doesNotMatch(await html(c, page), /By Extras/);
  assert.match(await html(c, page), /Hello/);
  await c.api("POST", "/api/addons/acme.extras/disable");
  assert.doesNotMatch(await html(c, page), /<aside>|data-os-block/);
  assert.doesNotMatch(await html(c, product), /data-os-block/);
  await c.api("POST", "/api/addons/acme.extras/enable");
  assert.match(await html(c, page), /<aside>Hello<\/aside>/, "back where it was");
});

test("blocks ask their addon: only what the manifest names, and it hears little about who asks", async () => {
  const c = await addonShop();
  await c.install(CODE, BLOCKS, SHOP);
  const v = visitor(c.app), ask = (a: string, input: unknown = null, who = v) => who.call("POST", `/api/shop/addons/acme.extras/${a}`, { input });
  assert.deepEqual((await ask("rate", 2)).json(), { value: { n: 2, twice: 4 } });
  const no = await ask("rate", 6);
  assert.deepEqual([no.statusCode, no.json().error], [422, "Five at most"]);
  for (const a of ["secret", "constructor", "nope"]) assert.equal((await ask(a)).statusCode, 404, a);
  assert.equal((await v.call("POST", "/api/shop/addons/no.addon/rate", { input: 1 })).statusCode, 404);
  assert.equal((await ask("rate", "x".repeat(11_000))).statusCode, 413);
  const who = (await ask("who")).json().value;
  assert.deepEqual([who.signedIn, who.customer, who.key.length], [false, null, 22]);
  assert.equal((await ask("who")).json().value.key, who.key);
  const { customer, cookie } = await signedInCustomer(c, "ann@b.io");
  assert.deepEqual((await ask("who", null, visitor(c.app, cookie))).json().value.customer, { id: customer.id, name: "Ann", email: "ann@b.io" });
  // Without "customers.read", not even who a signed-in customer is.
  await c.install(CODE, { ...BLOCKS, version: "1.1.0", capabilities: { storefront: ["blocks", "actions"] } }, SHOP);
  const blind = (await ask("who", null, visitor(c.app, cookie))).json().value;
  assert.deepEqual([blind.signedIn, blind.customer], [true, null]);
  let codes = 0;
  for (let i = 0; i < 80; i++) if ((await ask("rate", 1)).statusCode === 429) codes++;
  assert.ok(codes > 0, "asked too often");
  const missing = await c.api("POST", "/api/addons", { zip: b64(zip(addonFiles({ ...BLOCKS, version: "2.0.0" }, { ...SHOP, "index.js": "export default {};" }))), accept: ["storefront:blocks", "data:customers.read"] });
  assert.deepEqual(missing.json().issues.map((i: { message: string }) => i.message), ['index.js has no shopAction "rate"', 'index.js has no shopAction "who"']);
});

test("published as files: a theme's failure on one page is told, and what was looked at is kept a while", async () => {
  const c = await addonShop({ site: { dir: mkdtempSync(join(tmpdir(), "site-")), publish: true } });
  await c.product({ name: "Vase", price: 20 }); const odd = await c.product({ name: "Odd", price: 20 });
  await installTheme(c);
  const status = async () => { for (let i = 0; i < 600; i++) { const s = (await c.api("GET", "/api/site")).json(); if (s.state !== "publishing") return s; await new Promise((r) => setTimeout(r, 50)); } throw new Error("never published"); };
  await status();
  const link = (await c.api("POST", "/api/themes/preview", { id: "acme.nord" })).json().path, cookie = String((await c.app.inject({ url: link })).headers["set-cookie"]).split(";")[0];
  assert.doesNotMatch(await html(c, "/shop"), /class="nord"/);
  await use(c, { id: "acme.nord" });
  const s = await status();
  assert.deepEqual([s.state, s.problems.length, s.problems[0]?.address], ["published", 1, `/shop/product/${odd.id}`]);
  assert.match(s.problems[0].message, /Shown without the theme and addons' blocks: I don't know odd things/);
  assert.match(await html(c, "/shop"), /class="nord"/);
  await use(c, { back: true }); await status();
  assert.match(await html(c, "/shop", cookie), /class="nord"/, "the preview still works");
});
