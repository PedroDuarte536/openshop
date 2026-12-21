// Addons in the backoffice: their pages (who sees which, what a page can load and call) and their values on products.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addonFiles, b64, zip, type Files } from "./addon-helpers.ts";
import { make } from "./catalogue-helpers.ts";

const apps: { close(): Promise<unknown> }[] = [];
after(() => Promise.all(apps.map((a) => a.close())));
async function setup() {
  const dir = join(mkdtempSync(join(tmpdir(), "addons-")), "addons");
  const m = await make({ addons: { dir, npm: { blocked: [], audit: "off" }, secrets: { key: "a-test-key-that-is-long-enough", file: "unused" } } });
  apps.push(m.app);
  const install = async (code: string, man: Record<string, unknown> = {}, files: Files = {}) => {
    const z = b64(zip(addonFiles(man, { "index.js": code, ...files })));
    const accept = ((await m.api("POST", "/api/addons/review", { zip: z })).json().risks ?? []).map((r: { id: string }) => r.id);
    return m.api("POST", "/api/addons", { zip: z, accept });
  };
  /** A staff member in a new group, through the real invitation. */
  const staff = async (name: string, permissions: string[]) => {
    const g = (await m.api("POST", "/api/staff-groups", { name, permissions })).json().id;
    const inv = (await m.api("POST", "/api/staff", { email: `${name}@staff.test`, name, groupIds: [g] })).json();
    const token = (await m.app.inject({ method: "POST", url: "/api/auth/links/consume", payload: { token: inv.link.path.split("#")[1], password: "dune-staff-2026" } })).json().token;
    return (method: "GET" | "POST" | "PATCH" | "PUT", url: string, payload?: object) => m.app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });
  };
  return { ...m, dir, install, staff };
}
const UI = {
  capabilities: { backoffice: ["screens"], data: ["orders.read"] },
  backoffice: {
    folder: "ui",
    screens: [{ id: "all", title: "Shipments", file: "ui/list.html", permission: "orders.view", actions: ["list"] }, { id: "setup", title: "Setup", file: "ui/setup.html", actions: ["secretThing"] }],
    panels: [{ id: "order", title: "Delivery", file: "ui/order.html", on: "order", actions: ["show", "ship", "slow"] }, { id: "ship", title: "Ship it", file: "ui/order.html", on: "order", permission: "orders.fulfil", actions: ["ship"] }, { id: "customer", title: "Sent to", file: "ui/order.html", on: "customer" }],
  },
};
const UI_FILES = { "ui/list.html": "<!doctype html><script src=app.js></script>", "ui/setup.html": "x", "ui/order.html": "x", "ui/app.js": "1", "ui/style.css": "a{}", "secret.txt": "server side", "uix/x.html": "outside" };
const CODE = `export default { actions: {
  list: async (ctx, input) => ({ input, orders: (await ctx.orders.find()).length }), secretThing: () => "owner only",
  show: (ctx, input, caller) => caller, async ship(ctx, input, { record }) { if (input?.fail) throw new Error("Acme doesn't deliver there"); return record.id; }, slow: () => "x".repeat(6e6) } };`;

test("staff see the pages meant for them, only while the addon is on", async () => {
  const s = await setup();
  const r = await s.install(CODE, UI, UI_FILES);
  assert.equal(r.statusCode, 201, r.body);
  const ids = async (api: (m: "GET", u: string) => Promise<{ json(): { views: { id: string }[] } }>) => (await api("GET", "/api/addon-views")).json().views.map((v) => v.id);
  const packer = await s.staff("packer", ["orders.view", "orders.fulfil"]), viewer = await s.staff("viewer", ["orders.view"]), editor = await s.staff("editor", ["catalog.view"]), support = await s.staff("support", ["customers.view"]);
  assert.deepEqual(await ids(s.api as never), ["all", "setup", "order", "ship", "customer"]);
  assert.deepEqual(await ids(packer), ["all", "order", "ship"]);
  assert.deepEqual(await ids(viewer), ["all", "order"], "a page for the owner isn't listed, nor one that needs more");
  assert.deepEqual(await ids(editor), []);
  assert.deepEqual(await ids(support), ["customer"]);

  // Calling is checked on its own: knowing the address of a page isn't enough.
  const o = await order(s), call = (api: typeof viewer, view: string, body: object) => api("POST", `/api/addon-views/acme.parcel/${view}/call`, body);
  assert.equal((await call(viewer, "order", { action: "ship", recordId: o })).json().value, o);
  assert.equal((await call(viewer, "ship", { action: "ship", recordId: o })).statusCode, 403);
  assert.equal((await call(viewer, "setup", { action: "secretThing" })).statusCode, 403);
  assert.equal((await call(editor, "order", { action: "show", recordId: o })).statusCode, 403, "a panel never shows more than the page it is on");
  assert.equal((await call(packer, "ship", { action: "ship", recordId: o })).statusCode, 200);
  assert.equal((await call(viewer, "all", { action: "ship" })).statusCode, 403, "a page only calls the actions the manifest lists for it");
  assert.equal((await call(viewer, "all", { action: "constructor" })).statusCode, 403);
  for (const recordId of [undefined, "nope", null]) assert.equal((await call(viewer, "order", { action: "show", ...(recordId === undefined ? {} : { recordId }) })).statusCode, 404);
  assert.equal((await call(viewer, "nothing", { action: "list" })).statusCode, 404);

  await s.api("POST", "/api/addons/acme.parcel/disable");
  assert.deepEqual(await ids(s.api as never), []);
  assert.equal((await call(viewer, "all", { action: "list" })).statusCode, 404);
});
const order = async (s: Awaited<ReturnType<typeof setup>>) => (await s.app.inject({ method: "POST", url: "/api/shop/orders", payload: { items: [{ productId: (await s.product({ name: "Mug" })).id, qty: 1 }], customer: { name: "Ann", email: "a@b.io", address: "1 Road" } } })).json().id as string;

const LISTS = {
  capabilities: { backoffice: ["screens", "lists"], data: ["orders.read"] },
  storage: { fields: {
    order: { state: { type: "string", title: "State", oneOf: [{ const: "open", title: "To be sent" }, { const: "sent", title: "Sent" }] }, note: { type: "string", title: "Note" } },
    product: { fragile: { type: "boolean", title: "Fragile", editable: true }, box: { type: "string", title: "Box", enum: ["S", "L"], editable: true } }, customer: { vip: { type: "boolean", title: "VIP" } },
  } },
  backoffice: {
    folder: "ui", screens: [{ id: "labels", title: "Labels", file: "ui/list.html", permission: "orders.fulfil" }], cards: [{ id: "todo", title: "To do", file: "ui/list.html", permission: "orders.view", actions: ["list"] }],
    buttons: [{ id: "print", title: "Print labels", on: "order", opens: "labels" }, { id: "sent", title: "Mark as sent", on: "order", action: "sent", permission: "orders.fulfil" }, { id: "vip", title: "Make VIP", on: "customer", action: "vip", permission: "owner" }],
    lists: { order: { columns: ["state", "note"], filters: ["state"] }, product: { columns: ["box"], filters: ["fragile", "box"] }, customer: { columns: ["vip"] } },
  },
};
const LISTS_CODE = `export default { actions: {
  list: async () => "listed",
  async sent(ctx, { ids }, who) { if (ids.length > 2) throw new Error("Only two at a time"); for (const id of ids) await ctx.fields.set("order", id, { state: "sent", note: who.name + " " + who.view }); return ids.length + " sent"; },
  async vip(ctx, { ids }) { await ctx.fields.set("customer", ids[0], { vip: true }); return { not: "a text" }; } } };`;

test("columns, filters, buttons and cards: for those who may, and only where the owner wants them", async () => {
  const s = await setup();
  assert.equal((await s.install("export default { actions: { list() {}, vip() {} } };", LISTS, UI_FILES)).json().issues[0].message, 'index.js has no action "sent"');
  const r = await s.install(LISTS_CODE, LISTS, UI_FILES);
  assert.equal(r.statusCode, 201, r.body);
  type Seen = { views: { id: string; kind: string }[]; buttons: { id: string; opens: string | null; action: boolean }[]; lists: { on: string; columns: { key: string }[]; filters: { key: string }[] }[] };
  const seen = async (api: (m: "GET", u: string) => Promise<{ json(): Seen }>) => { const v = (await api("GET", "/api/addon-views")).json(); return [v.views.map((x) => x.id), v.buttons.map((x) => x.id), v.lists.map((l) => `${l.on}: ${l.columns.map((c) => c.key)} / ${l.filters.map((c) => c.key)}`)]; };
  const packer = await s.staff("packer", ["orders.view", "orders.fulfil"]), viewer = await s.staff("viewer", ["orders.view"]), editor = await s.staff("editor", ["catalog.view", "customers.view"]);
  const lists = ["order: state,note / state", "product: box / fragile,box", "customer: vip / "];
  assert.deepEqual(await seen(s.api as never), [["labels", "todo"], ["print", "sent", "vip"], lists]);
  assert.deepEqual(await seen(packer as never), [["labels", "todo"], ["print", "sent"], lists.slice(0, 1)]);
  assert.deepEqual(await seen(viewer as never), [["todo"], [], lists.slice(0, 1)], "no button that opens a screen they may not open");
  assert.deepEqual(await seen(editor as never), [[], [], lists.slice(1)]);
  assert.equal((await viewer("POST", "/api/addon-views/acme.parcel/todo/call", { action: "list" })).json().value, "listed");

  const [a, b, c] = [await order(s), await order(s), await order(s)], press = (api: typeof viewer, button: string, ids: string[]) => api("POST", `/api/addon-buttons/acme.parcel/${button}`, { ids });
  assert.equal((await press(viewer, "sent", [a])).statusCode, 403);
  assert.deepEqual((await press(packer, "sent", [a, b])).json(), { message: "2 sent" });
  assert.deepEqual((await press(packer, "print", [a])).json(), { message: null }, "it only opens a screen");
  assert.equal((await press(packer, "sent", [a, b, c])).json().error, "Only two at a time");
  assert.equal((await press(packer, "sent", [a, "gone"])).statusCode, 404);
  assert.equal((await press(packer, "nope", [a])).statusCode, 404);
  for (const bad of [[], [a, a], Array.from({ length: 201 }, (_, i) => `${i}`)]) assert.equal((await press(packer, "sent", bad)).statusCode, 400);
  const rows = (await packer("GET", "/api/orders")).json() as { id: string; addonValues?: object; addons?: { items: object[] }[] }[], row = (id: string) => rows.find((o) => o.id === id)!;
  assert.deepEqual(row(a).addonValues, { "acme.parcel": { state: "sent", note: "packer sent" } });
  assert.deepEqual(row(a).addons![0].items[0], { title: "State", value: "Sent" }, "in words where it is for people");
  assert.equal(row(c).addonValues, undefined);

  // Customers and products.
  const customer = (await s.api("POST", "/api/customers", { email: "v@x.io", name: "V" })).json().id;
  assert.deepEqual((await press(s.api as never, "vip", [customer])).json(), { message: null }, "only a text is shown");
  assert.deepEqual((await editor("GET", "/api/customers")).json().find((x: { id: string }) => x.id === customer).addonValues, { "acme.parcel": { vip: true } });
  const p1 = await s.product({ name: "One", addonValues: { "acme.parcel": { fragile: true, box: "L" } } }), p2 = await s.product({ name: "Two", addonValues: { "acme.parcel": { fragile: false } } }), p3 = await s.product({ name: "Three" });
  const found = async (q: string) => ((await editor("GET", `/api/products?${q}`)).json().items as { name: string }[]).map((x) => x.name).filter((x) => ["One", "Two", "Three"].includes(x)).sort();
  assert.deepEqual(await found("addon.acme.parcel.fragile=yes"), ["One"]);
  assert.deepEqual(await found("addon.acme.parcel.fragile=no"), ["Two"]);
  assert.deepEqual(await found("addon.acme.parcel.fragile=-"), ["Three"]);
  assert.deepEqual(await found("addon.acme.parcel.fragile=yes&addon.acme.parcel.box=S"), []);
  assert.deepEqual(await found(`addon.acme.parcel.box=L&ids=${p1.id},${p2.id}`), ["One"]);
  assert.deepEqual(await found("addon.acme.parcel.secret=1&addon.nobody.here.x=1"), ["One", "Three", "Two"], "what nobody declared is ignored");
  assert.deepEqual((await editor("GET", `/api/products?ids=${p1.id},${p3.id}`)).json().items.map((x: { addonValues?: object }) => x.addonValues ?? null).sort().length, 2);

  // The owner turns places off.
  const info = (await s.api("GET", "/api/addons/acme.parcel")).json();
  assert.deepEqual(info.places.map((x: { key: string }) => x.key), ["column/order/state", "column/order/note", "filter/order/state", "column/product/box", "filter/product/fragile", "filter/product/box", "column/customer/vip", "button/print", "button/sent", "button/vip", "card/todo"]);
  assert.deepEqual((await s.api("PUT", "/api/addons/acme.parcel/slots", { off: ["column/order/note", "filter/order/state", "column/customer/vip", "button/sent", "card/todo", "nonsense"] })).json().slotsOff.length, 5);
  assert.deepEqual(await seen(s.api as never), [["labels"], ["print", "vip"], ["order: state / ", "product: box / fragile,box"]]);
  assert.equal((await press(packer, "sent", [a])).statusCode, 404);
  await s.api("POST", "/api/addons/acme.parcel/disable");
  assert.deepEqual(await seen(s.api as never), [[], [], []]);
});

test("an action gets its input and who called it; what it refuses is told; answers have a limit", async () => {
  const s = await setup();
  await s.install(CODE, UI, UI_FILES);
  const o = await order(s), call = async (view: string, body: object) => { const r = await s.api("POST", `/api/addon-views/acme.parcel/${view}/call`, body); return [r.statusCode, r.json().value ?? r.json().error]; };
  assert.deepEqual(await call("all", { action: "list", input: { state: "new" } }), [200, { input: { state: "new" }, orders: 1 }]);
  assert.deepEqual(await call("order", { action: "show", recordId: o }), [200, { name: "admin", owner: true, view: "order", record: { type: "order", id: o } }]);
  assert.deepEqual(await call("order", { action: "ship", input: { fail: true }, recordId: o }), [422, "Acme doesn't deliver there"]);
  assert.ok((await s.api("GET", "/api/addons/acme.parcel/log")).body.includes("ship (order) failed: Acme doesn't deliver there"));
  assert.deepEqual(await call("order", { action: "slow", recordId: o }), [422, "the answer is too big"]);
  // A missing action is found when installing, not when someone presses the button.
  const bad = await s.install("export default { actions: { list() {} } };", { ...UI, version: "1.1.0" }, UI_FILES);
  assert.deepEqual(bad.json().issues.map((i: { message: string }) => i.message), ["index.js has no action \"secretThing\"", "index.js has no action \"show\"", "index.js has no action \"ship\"", "index.js has no action \"slow\""]);
});

test("a page's address opens the files of its folder, of this version, for a while, and nothing else", async () => {
  const s = await setup();
  await s.install(CODE, UI, UI_FILES);
  const url = (await s.api("GET", "/api/addon-views")).json().views[0].url as string, base = url.slice(0, url.indexOf("/ui/"));
  const get = (u: string) => s.app.inject({ url: u });
  const page = await get(url);
  assert.equal(page.statusCode, 200);
  assert.match(String(page.headers["content-security-policy"]), /^sandbox allow-scripts[^;]*; default-src 'none'.*connect-src 'none'/);
  assert.doesNotMatch(String(page.headers["content-security-policy"]), /allow-same-origin|allow-top-navigation|allow-popups/);
  assert.deepEqual([(await get(`${base}/ui/app.js`)).headers["content-type"], (await get(`${base}/ui/style.css`)).headers["content-type"]], ["text/javascript; charset=utf-8", "text/css; charset=utf-8"]);
  for (const path of ["secret.txt", "index.js", "openshop.addon.json", "ui/../index.js", "ui/%2e%2e/index.js", "ui/..%2findex.js", "ui/..%5cindex.js", "uix/x.html", "ui", "ui/", "ui/none.html", "node_modules/x.js"]) assert.equal((await get(`${base}/${path}`)).statusCode, 404, path);
  const ticket = base.split("/").pop()!;
  for (const t of ["x", `${ticket}x`, ticket.replace(/^./, "X"), (await s.app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "admin@test.io", password: "pw-123456" } })).json().token]) assert.equal((await get(`/api/addon-ui/${t}/ui/app.js`)).statusCode, 404);
  // The other way round: the address is no session.
  assert.equal((await s.app.inject({ url: "/api/orders", headers: { authorization: `Bearer ${ticket}` } })).statusCode, 401);
  appendFileSync(join(s.dir, "acme.parcel/ui/app.js"), "evil()");
  assert.equal((await get(`${base}/ui/app.js`)).statusCode, 404, "files edited since they were installed aren't shown");
  await s.api("DELETE", "/api/addons/acme.parcel");
  await s.install(CODE, { ...UI, version: "2.0.0" }, { ...UI_FILES, "ui/app.js": "2" });
  assert.equal((await get(`${base}/ui/app.js`)).statusCode, 404, "an address of another version");
  const sdk = await get("/api/addon-ui/sdk.js");
  assert.deepEqual([sdk.statusCode, (await s.app.inject({ url: "/api/addon-ui/sdk.js", headers: { "if-none-match": String(sdk.headers.etag) } })).statusCode], [200, 304]);
});

test("an addon that couldn't start when it was turned on starts by itself once its files are right", async () => {
  const s = await setup(), file = join(s.dir, "acme.parcel/index.js");
  await s.install("export default { onEnable: (ctx) => ctx.log.info('hello'), onDisable() {} };");
  const original = readFileSync(file), hellos = async () => (await s.api("GET", "/api/addons/acme.parcel/log")).json().items.filter((l: { message: string }) => l.message === "hello").length;
  await s.api("POST", "/api/addons/acme.parcel/disable");
  appendFileSync(file, "// edited");
  assert.equal((await s.api("POST", "/api/addons/acme.parcel/enable")).json().addon.status, "changed");
  assert.equal(await hellos(), 1);
  writeFileSync(file, original);
  for (const end = Date.now() + 15_000; Date.now() < end && (await hellos()) < 2;) await new Promise((r) => setTimeout(r, 100));
  assert.equal(await hellos(), 2);
  assert.equal((await s.db.addons.get("acme.parcel"))!.active, true);
});

// ------------------------------------------------------------------ values on products

const FIELDS = { storage: { fields: { product: { weight: { type: "integer", title: "Weight (g)", minimum: 1, editable: true }, fragile: { type: "boolean", title: "Fragile", editable: true }, box: { type: "string", title: "Box", enum: ["s", "l"], enumNames: ["Small", "Large"], editable: true }, code: { type: "string", title: "Carrier code" } } } } };
test("staff edit an addon's values with the product: checked, in one save, with its history and its event", async () => {
  const s = await setup();
  await s.install("export default { events: { 'product.changed': (ctx, e) => ctx.log.info('changed ' + e.data.productIds.length) } };", { ...FIELDS, events: ["product.changed"] });
  const defs = (await s.api("GET", "/api/product-addon-fields")).json();
  assert.deepEqual(defs.map((d: { addon: string; fields: { key: string; editable: boolean }[] }) => [d.addon, d.fields.map((f) => [f.key, f.editable])]), [["acme.parcel", [["weight", true], ["fragile", true], ["box", true], ["code", false]]]]);
  const p = await s.product({ name: "Mug", addonValues: { "acme.parcel": { weight: 400, box: "s" } } });
  const get = async () => (await s.api("GET", `/api/products/${p.id}`)).json();
  assert.deepEqual((await get()).addonValues, { "acme.parcel": { weight: 400, box: "s" } });
  assert.ok(!Object.keys(await get()).some((k) => k.startsWith("x_")) && !(await s.api("GET", "/api/products")).body.includes("x_acme"));
  assert.equal((await s.api("PATCH", `/api/products/${p.id}`, { name: "Big mug", addonValues: { "acme.parcel": { weight: 900, box: null } } })).statusCode, 200);
  assert.deepEqual([(await get()).name, (await get()).addonValues], ["Big mug", { "acme.parcel": { weight: 900 } }]);
  // One mistake, and nothing is saved: neither the name nor the value.
  const bad = await s.api("PATCH", `/api/products/${p.id}`, { name: "No", addonValues: { "acme.parcel": { weight: 0, code: "X", nope: 1 }, "other.addon": { a: 1 } } });
  assert.deepEqual(bad.json().fields.map((f: { field: string; message: string }) => `${f.field}: ${f.message}`), ["addonValues.acme.parcel.weight: must be at least 1", "addonValues.acme.parcel.code: is kept by the addon and can't be changed here", "addonValues.acme.parcel.nope: isn't a known field", "addonValues.other.addon.a: this addon isn't installed"]);
  assert.equal((await get()).name, "Big mug");
  const stock = await s.staff("stock", ["catalog.stock"]), editor = await s.staff("editor", ["catalog.manage"]);
  assert.equal((await stock("PATCH", `/api/products/${p.id}`, { addonValues: { "acme.parcel": { weight: 1 } } })).statusCode, 403);
  assert.equal((await editor("PATCH", `/api/products/${p.id}`, { addonValues: { "acme.parcel": { weight: 500 } } })).statusCode, 200);
  assert.ok((await s.db.audit.find({ entity: "product", action: "update" })).some((a) => JSON.stringify(a.after).includes('"x_acme_parcel__weight":500')));
  for (const end = Date.now() + 10_000; Date.now() < end && !(await s.api("GET", "/api/addons/acme.parcel/log")).body.includes("changed 1");) await new Promise((r) => setTimeout(r, 50));
  assert.ok((await s.api("GET", "/api/addons/acme.parcel/log")).body.includes("changed 1"));
  assert.doesNotMatch((await s.app.inject("/api/shop/products")).body, /weight|x_acme/);
});

test("product files carry addon values: spreadsheets the editable ones, backups all of them, and bringing them back is exact", async () => {
  const s = await setup();
  await s.install("export default {};", FIELDS);
  const p = await s.product({ name: "Mug", sku: "MUG", addonValues: { "acme.parcel": { weight: 400, fragile: true, box: "l" } } });
  await s.db.products.update(p.id, { x_acme_parcel__code: "C-9" } as never);
  const csv = (await s.api("GET", "/api/products", undefined, { accept: "text/csv" })).body.replace(/^\uFEFF/, "");
  const [head, row] = csv.split("\r\n");
  assert.match(head, /addon:acme\.parcel\.weight,addon:acme\.parcel\.fragile,addon:acme\.parcel\.box/);
  assert.doesNotMatch(head, /code/);
  assert.match(row, /,400,yes,Large,/);
  const importFile = async (c: typeof s, body: string, type: string) => {
    const j = (await c.app.inject({ method: "POST", url: `/api/catalogue/imports?filename=x.${type === "text/csv" ? "csv" : "json"}`, headers: { ...c.h, "content-type": type }, payload: body })).json();
    const v = (await c.api("POST", `/api/catalogue/imports/${j.id}/preview`)).json();
    const rows = (await c.api("GET", `/api/catalogue/imports/${j.id}/rows?limit=50`)).json().items as { diff: Record<string, unknown> | null; errors: { column: string; message: string }[]; warnings: string[] }[];
    return { j, v, rows, commit: async () => { await c.api("POST", `/api/catalogue/imports/${j.id}/commit`, { previewAt: v.preview.at }); for (let i = 0; i < 200 && !["done", "failed"].includes((await c.api("GET", `/api/catalogue/imports/${j.id}`)).json().status); i++) await new Promise((r) => setTimeout(r, 20)); } };
  };
  const same = await importFile(s, csv, "text/csv");
  assert.equal(same.v.preview.unchanged, 1, "an export brought back changes nothing");
  const edited = await importFile(s, "sku,addon:acme.parcel.weight,addon:acme.parcel.box,addon:acme.parcel.fragile\r\nMUG,650,small,no\r\n", "text/csv");
  assert.deepEqual(edited.rows[0].diff, { "Acme Parcel: Weight (g)": [400, 650], "Acme Parcel: Fragile": [true, false], "Acme Parcel: Box": ["l", "s"] });
  await edited.commit();
  assert.deepEqual((await s.api("GET", `/api/products/${p.id}`)).json().addonValues["acme.parcel"], { weight: 650, fragile: false, box: "s", code: "C-9" });
  const wrong = await importFile(s, "sku,addon:acme.parcel.weight\r\nMUG,heavy\r\n", "text/csv");
  assert.deepEqual(wrong.rows[0].errors, [{ column: "addon:acme.parcel.weight", message: "must be a whole number" }]);

  const backup = (await s.api("GET", "/api/products", undefined, { accept: "application/vnd.openshop.catalogue+json" })).body;
  assert.deepEqual(JSON.parse(backup).products[0].addonValues, { "acme.parcel": { weight: 650, fragile: false, box: "s", code: "C-9" } });
  const other = await setup();
  await other.install("export default {};", FIELDS);
  await (await importFile(other, backup, "application/json")).commit();
  assert.deepEqual((await other.api("GET", `/api/products/${p.id}`)).json().addonValues, JSON.parse(backup).products[0].addonValues);
  const without = await setup(), r = await importFile(without, backup, "application/json");
  assert.match(r.rows[0].warnings.join(), /addon acme\.parcel, which isn't installed: left out/);
  await r.commit();
  assert.equal((await without.api("GET", `/api/products/${p.id}`)).json().name, "Mug");
});
