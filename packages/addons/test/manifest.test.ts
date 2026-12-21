import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ADDON_API_VERSION, CAPABILITIES, capabilitiesOf, isAddonFile, isHost, parseManifest, risksOf, type AddonManifest } from "../src/index.ts";

const base: AddonManifest = { manifestVersion: 1, id: "acme.parcel", type: "extension", name: "Acme Parcel", version: "1.2.0", developer: { name: "Acme" }, openshop: "^0.2.0", main: "dist/index.js" };
const issues = (over: object) => parseManifest(JSON.stringify({ ...base, ...over })).issues.map((i) => `${i.path}: ${i.message}`);

test("a good manifest is returned as written, also with a byte order mark", () => {
  const r = parseManifest("\uFEFF" + JSON.stringify(base));
  assert.deepEqual(r, { manifest: base, issues: [] });
  const theme = { ...base, type: "theme", main: undefined, theme: { layout: "Layout.astro", styles: ["a.css"], pages: { product: "pages/Product.astro" }, look: { primary: "#112233", font: "poster" } } };
  assert.deepEqual(issues(theme), []);
});

test("every problem is reported at once, in words", () => {
  assert.deepEqual(parseManifest("{").issues[0].path, "openshop.addon.json");
  assert.deepEqual(issues({ id: "Acme Parcel", colour: "red", developer: {} }).sort(), [
    "colour: isn't a known field", "developer.name: is missing", 'id: must be vendor.name in lower-case letters and digits, for example "acme.parcel"',
  ]);
  assert.match(issues({ capabilities: { data: ["orders.delete"] } })[0], /^capabilities\.data\.0: must be one of: products\.read/);
  assert.match(issues({ manifestVersion: 2 })[0], /must be 1/);
  assert.match(issues({ main: "index.ts" })[0], /compiled/);
  assert.match(issues({ version: "1.2" })[0], /^version: /);
  assert.match(issues({ version: "v1.2.0" })[0], /^version: /);
  assert.match(issues({ openshop: "soon" })[0], /range/);
  assert.match(issues({ openshop: "^9.0.0" })[0], new RegExp(`has ${ADDON_API_VERSION}`));
  assert.match(issues({ main: undefined })[0], /^main: is missing/);
  assert.match(issues({ type: "theme" })[0], /^theme: is missing/);
  assert.match(issues({ theme: { layout: "l.astro" } })[0], /^theme: is only for/);
  for (const v of ["[]", "null", "3", '"x"']) assert.ok(parseManifest(v).issues.length, v);
});

test("ids can become folder and collection names: no two ids can clash, none can escape", () => {
  for (const id of ["acme", "acme.parcel.eu", "acme-x.parcel", "acme_x.parcel", "../x.y", "a.b", "acme.", ".acme", "1acme.parcel", "acme.Parcel", "__proto__.x"]) assert.equal(issues({ id }).length, 1, id);
});

test("paths stay inside the addon", () => {
  for (const p of ["index.js", "dist/index.js", "a b/c.js"]) assert.ok(isAddonFile(p), p);
  for (const p of ["", "/etc/x.js", "../x.js", "a/../../x.js", "a//b.js", "./a.js", "a\\b.js", "C:/x.js", "node_modules/x/i.js", "a/node_modules/b.js", ".git/x.js", "a\0.js"]) assert.ok(!isAddonFile(p), p);
  assert.match(issues({ main: "../../apps/api/src/main.js" })[0], /path inside the addon/);
});

test("hosts are host names, nothing else", () => {
  for (const h of ["api.acme.dev", "*.acme.dev", "api.acme.dev:8443", "*", "localhost:4000", "10.0.0.5"]) assert.ok(isHost(h), h);
  for (const h of ["https://api.acme.dev", "api.acme.dev/v1", "a b", "", "API.acme.dev", "*.*", "a@b.dev", "api.*.dev"]) assert.ok(!isHost(h), h);
  assert.match(issues({ capabilities: { network: ["https://api.acme.dev"] } })[0], /Leave out https/);
});

test("capabilities are listed in words; only those that could do harm need acceptance", () => {
  const m = { capabilities: { network: ["api.acme.dev"], data: ["carts.read" as const, "orders.read" as const], checkout: ["steps" as const, "charges" as const] } };
  assert.deepEqual(capabilitiesOf(m).map((c) => c.id), ["network:api.acme.dev", "data:carts.read", "data:orders.read", "checkout:steps", "checkout:charges"]);
  assert.deepEqual(risksOf(m).map((c) => c.id), ["data:orders.read"]);
  assert.deepEqual(risksOf({ capabilities: { network: ["*", "localhost:5432", "192.168.1.4", "db.internal", "ok.dev"] } }).map((r) => r.id), ["network:*", "network:localhost:5432", "network:192.168.1.4", "network:db.internal"]);
  assert.deepEqual(capabilitiesOf({}), []);
});

test("the schema for editors and the capability texts list the same capabilities", () => {
  const s = JSON.parse(readFileSync(new URL("../openshop.addon.schema.json", import.meta.url), "utf8")).properties.capabilities.properties;
  assert.deepEqual(Object.keys(s).filter((k) => k !== "network").sort(), Object.keys(CAPABILITIES).sort());
  for (const [g, defs] of Object.entries(CAPABILITIES)) assert.deepEqual([...s[g].items.enum].sort(), Object.keys(defs).sort(), g);
});

test("themes: components and styles, no code on the server", () => {
  const theme = (t: object, more: object = {}) => issues({ type: "theme", main: undefined, theme: t, ...more });
  assert.deepEqual(theme({ styles: ["a.css"] }), []);
  assert.match(theme({})[0], /^theme: says nothing/);
  assert.match(theme({ layout: "l.html" })[0], /^theme\.layout: must be an \.astro file/);
  assert.match(theme({ pages: { login: "a.astro" } })[0], /^theme\.pages\.login: isn't a known field/);
  assert.match(theme({ look: { primary: "red" } })[0], /^theme\.look\.primary/);
  assert.deepEqual(theme({ styles: ["a.css"] }, { main: "index.js", capabilities: { data: ["orders.read"] } }).map((i) => i.split(":")[0]), ["main", "capabilities.data"]);
  assert.deepEqual(risksOf({ type: "theme" }).map((r) => r.id), ["theme"], "the owner always hears that it runs in customers' browsers");
});

test("blocks, slots and actions in the shop", () => {
  const block = { id: "countdown", title: "Countdown", component: "shop/Countdown.svelte", settings: { required: ["until"], properties: { until: { type: "string", title: "Until" } } } };
  const shop = (storefront: object, caps: string[] = ["blocks"]) => issues({ storefront, capabilities: { storefront: caps } });
  assert.deepEqual(shop({ blocks: [block], slots: [{ slot: "product.after-buy", block: "countdown", settings: { until: "noon" } }], actions: ["left"] }, ["blocks", "actions"]), []);
  assert.match(issues({ storefront: { blocks: [block] } })[0], /^capabilities\.storefront: must include "blocks"/);
  assert.match(shop({ blocks: [{ ...block, component: "Countdown.svelte" }] })[0], /^storefront\.blocks\.0\.component: must be a \.svelte, \.astro or \.js file in a folder/);
  assert.match(shop({ blocks: [block, block] })[0], /used twice/);
  assert.match(shop({ blocks: [{ ...block, settings: { properties: { a: { type: "array", items: { type: "object", properties: {} } } } } }] })[0], /^storefront\.blocks\.0\.settings\.a/);
  assert.match(shop({ slots: [{ slot: "page.top", block: "nope" }] })[0], /there is no block "nope"/);
  assert.match(shop({ blocks: [block], slots: [{ slot: "everywhere", block: "countdown" }] })[0], /must be one of: page\.top/);
  assert.match(shop({ blocks: [block], slots: [{ slot: "page.top", block: "countdown", settings: { until: 5 } }] })[0], /^storefront\.slots\.0\.settings\.until: must be text/);
  assert.match(shop({ blocks: [{ ...block, component: "shop/A.astro" }], slots: [{ slot: "cart.summary", block: "countdown" }] })[0], /interactive part/);
  assert.match(shop({ blocks: [block], actions: ["a"] })[0], /^capabilities\.storefront: must include "actions"/);
  assert.match(shop({ blocks: [block] }, ["blocks", "actions"])[0], /^storefront\.actions: is missing/);
});
