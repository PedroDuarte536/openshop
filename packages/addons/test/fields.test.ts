import { test } from "node:test";
import assert from "node:assert/strict";
import { checkValues, listParts, missingSettings, parseFields, parseManifest, placesOf, recordFields, risksOf, withDefaults, type Field, valueText } from "../src/index.ts";

const schema = {
  type: "object", required: ["apiKey", "sender"],
  properties: {
    apiKey: { type: "string", title: "API key", writeOnly: true, minLength: 4 },
    sender: { type: "string", format: "email" }, site: { type: "string", format: "uri" }, note: { type: "string", format: "textarea", maxLength: 20 },
    price: { type: "number", minimum: 0, default: 4.99 }, days: { type: "integer", maximum: 30 }, live: { type: "boolean", default: false },
    service: { type: "string", enum: ["std", "exp"], enumNames: ["Standard", "Express"], default: "std" }, countries: { type: "array", items: { type: "string", enum: ["PT", "ES", "FR"] } },
    zones: { type: "array", maxItems: 2, items: { type: "object", required: ["country"], properties: { country: { type: "string", enum: ["PT", "ES"] }, price: { type: "number", minimum: 0 } } } },
  },
};
const parse = (s: unknown) => parseFields(s, "settings", { secrets: true, tables: true });
const { fields, issues } = parse(schema);

test("a settings schema becomes fields the backoffice can draw", () => {
  assert.deepEqual(issues, []);
  assert.deepEqual(fields.map((f) => [f.key, f.type]), [["apiKey", "secret"], ["sender", "email"], ["site", "url"], ["note", "multiline"], ["price", "number"], ["days", "integer"], ["live", "boolean"], ["service", "choice"], ["countries", "choices"], ["zones", "table"]]);
  assert.deepEqual(fields[0], { key: "apiKey", title: "API key", help: null, required: true, type: "secret", minLength: 4 });
  assert.deepEqual((fields[7] as { options: unknown }).options, [{ value: "std", label: "Standard" }, { value: "exp", label: "Express" }]);
});

test("what can't be drawn or checked is refused with where it is", () => {
  const one = (prop: unknown, extra: object = {}) => parse({ type: "object", properties: { a: prop }, ...extra }).issues.map((i) => `${i.path}: ${i.message}`);
  assert.match(parse([]).issues[0].message, /must be a JSON Schema/);
  for (const [prop, re] of [
    [{ type: "string", pattern: "(a+)+$" }, /^settings\.a\.pattern: isn't supported/], [{ type: "object", properties: {} }, /^settings\.a\.type/], [{ type: "string", format: "date" }, /format: must be one of/],
    [{ type: "string", enum: [] }, /different texts/], [{ type: "string", enum: ["x", "x"] }, /different texts/], [{ type: "number", default: "x" }, /^settings\.a\.default: must be a number/],
    [{ type: "string", writeOnly: true, default: "x" }, /can't have a default/], [{ type: "array", items: { type: "object", properties: { k: { type: "string", writeOnly: true } } } }, /only possible as direct settings/],
    [{ type: "array", items: { type: "object", properties: { k: { type: "array", items: { type: "object", properties: {} } } } } }, /items\.k\.type/], [{ type: "number", minimum: "1" }, /must be a number/], [3, /must be an object/], [{ $ref: "#/x" }, /type: must be/],
  ] as const) assert.match(one(prop).join("\n"), re, JSON.stringify(prop));
  assert.match(parse({ type: "object", properties: { "a b": { type: "string" }, __proto__x: { type: "string" } } }).issues.map((i) => i.message).join(), /lower-case letter/);
  assert.match(one({ type: "string" }, { required: ["b"] })[0], /names "b"/);
  assert.match(one({ type: "string" }, { allOf: [] })[0], /allOf/);
});

test("values are cleaned and checked, also inside tables", () => {
  const ok = checkValues(fields, { apiKey: " sk_1234\n", sender: " a@b.io ", price: 0, zones: [{ country: "PT", price: 3 }], countries: ["FR", "PT"], site: "" });
  assert.deepEqual(ok, { issues: [], values: { apiKey: "sk_1234", sender: "a@b.io", price: 0, countries: ["PT", "FR"], zones: [{ country: "PT", price: 3 }] } });
  const bad = checkValues(fields, { apiKey: "abc", sender: "x", site: "javascript:alert(1)", note: "x".repeat(21), price: -1, days: 1.5, live: "yes", service: "slow", countries: ["XX"], zones: [{ price: -1 }], extra: 1 });
  assert.deepEqual(Object.fromEntries(bad.issues.map((i) => [i.field, i.message])), {
    extra: "isn't a known field", apiKey: "must have at least 4 characters", sender: "must be an email address", site: "must be an address starting with https:// or http://", note: "must have at most 20 characters",
    price: "must be at least 0", days: "must be a whole number", live: "must be yes or no", service: "must be one of the choices", countries: "must only contain the choices", "zones.0.country": "is required", "zones.0.price": "must be at least 0",
  });
  assert.equal(checkValues(fields, { zones: [{ country: "PT" }, { country: "PT" }, { country: "PT" }] }, { partial: true }).issues[0].message, "can have at most 2 rows");
  assert.deepEqual(checkValues(fields, {}).issues.map((i) => i.field), ["apiKey", "sender"]);
  assert.deepEqual(checkValues(fields, {}, { partial: true }).issues, []);
  for (const v of [null, [], "x"]) assert.equal(checkValues(fields, v).issues.length, 1);
  assert.deepEqual(checkValues(fields, JSON.parse('{"__proto__": 1, "constructor": 2}'), { partial: true }).issues.length, 2);
});

test("defaults apply until the owner chooses; required settings without a value are what the addon waits for", () => {
  assert.deepEqual(withDefaults(fields, { price: 1 }), { price: 1, live: false, service: "std" });
  assert.deepEqual(missingSettings(fields, {}, new Set()), ["apiKey", "sender"]);
  assert.deepEqual(missingSettings(fields, { sender: "a@b.io" }, new Set(["apiKey"])), []);
  const withDefault: Field[] = [{ key: "a", title: "a", help: null, required: true, type: "text", default: "x" }];
  assert.deepEqual(missingSettings(withDefault, {}, new Set()), []);
});

const base = { manifestVersion: 1, id: "acme.parcel", type: "extension", name: "A", version: "1.0.0", developer: { name: "A" }, openshop: "^0.2.0", main: "i.js" };
const manifest = (over: object) => parseManifest(JSON.stringify({ ...base, ...over }));
test("events and storage are declared in the manifest, and checked", () => {
  const storage = { collections: { shipments: { indexes: [{ fields: ["orderId"], unique: true }, { fields: ["status", "at"] }] } }, fields: { order: { shipmentId: { type: "string", title: "Shipment", index: true }, label: { type: "string" } } } };
  const r = manifest({ events: ["order.placed", "time.hourly"], storage, capabilities: { secrets: ["read"] } });
  assert.deepEqual(r.issues, []);
  const f = recordFields(r.manifest!, "order");
  assert.deepEqual([f.fields.map((x) => x.key), f.indexed], [["shipmentId", "label"], ["shipmentId"]]);
  assert.deepEqual(recordFields(r.manifest!, "product"), { fields: [], indexed: [], editable: [], issues: [] });
  const paths = (over: object) => manifest(over).issues.map((i) => i.path);
  assert.deepEqual(paths({ events: ["order.deleted"] }), ["events.0"]);
  assert.ok(paths({ storage: { collections: { "Bad Name": {} } } }).length);
  assert.ok(paths({ storage: { collections: { a: { indexes: [{ fields: ["a') --"] }] } } } }).length);
  assert.ok(paths({ storage: { fields: { cart: { a: { type: "string" } } } } }).length);
  assert.deepEqual(paths({ storage: { fields: { order: { a: { type: "string", writeOnly: true } } } } }), ["storage.fields.order.a.writeOnly"]);
  assert.deepEqual(paths({ storage: { fields: { order: { a: { type: "string", index: "yes" } } } } }), ["storage.fields.order.a.index"]);
  assert.deepEqual(paths({ type: "theme", main: undefined, theme: { layout: "l.astro" }, events: ["time.daily"] }), ["events"]);
});

test("backoffice pages: in their own folder, with their own names, for the staff they are meant for", async () => {
  const { addonViews } = await import("../src/index.ts");
  const { PERMISSION_IDS } = await import("@openshop/iam");
  const { readFileSync } = await import("node:fs");
  const ok = { capabilities: { backoffice: ["screens"] }, backoffice: { folder: "ui", screens: [{ id: "shipments", title: "Shipments", file: "ui/list.html", permission: "orders.view", actions: ["list"] }], panels: [{ id: "delivery", title: "Delivery", file: "ui/order.html", on: "order" }] } };
  const r = manifest(ok);
  assert.deepEqual(r.issues, []);
  assert.deepEqual(addonViews(r.manifest!).map((v) => [v.kind, v.id, v.on]), [["screen", "shipments", null], ["panel", "delivery", "order"]]);
  const with_ = (b: object, caps: object = ok.capabilities) => manifest({ capabilities: caps, backoffice: { ...ok.backoffice, ...b } }).issues.map((i) => `${i.path}: ${i.message}`).join("\n");
  assert.match(with_({}, {}), /capabilities\.backoffice: must include "screens"/);
  assert.match(with_({ folder: "../x" }), /backoffice\.folder/);
  assert.match(with_({ screens: [], panels: [] }), /adds nothing/);
  assert.match(with_({ panels: [{ id: "shipments", title: "x", file: "ui/a.html", on: "order" }] }), /panels\.0\.id: "shipments" is used twice/);
  assert.match(with_({ panels: [{ id: "p", title: "x", file: "secret/a.html", on: "order" }] }), /panels\.0\.file: must be in the folder "ui"/);
  assert.match(with_({ panels: [{ id: "p", title: "x", file: "ui/a.js", on: "order" }] }), /must be an \.html file/);
  assert.match(with_({ panels: [{ id: "p", title: "x", file: "ui/a.html", on: "cart" }] }), /must be one of: order, product, customer/);
  assert.match(with_({ screens: [{ id: "p", title: "x", file: "ui/a.html", permission: "everything" }] }), /permission: must be one of/);
  const s = JSON.parse(readFileSync(new URL("../openshop.addon.schema.json", import.meta.url), "utf8")).properties.backoffice.properties;
  for (const list of [s.screens, s.panels, s.cards, s.buttons]) assert.deepEqual(list.items.properties.permission.enum, ["owner", ...PERMISSION_IDS], "the permissions in the schema are the ones staff can have");
});

test("places in lists and on the start page: of values the addon keeps, and doing something", () => {
  const of = (backoffice: object, over: object = {}) => parseManifest(JSON.stringify({
    manifestVersion: 1, id: "acme.parcel", type: "extension", name: "P", version: "1.0.0", developer: { name: "A" }, openshop: "^0.2.0", main: "i.js", capabilities: { backoffice: ["screens", "lists"] },
    storage: { fields: { order: { state: { type: "string", title: "State", enum: ["open", "sent"] }, note: { type: "string", title: "Note" }, fast: { type: "boolean", title: "Fast" } } } }, backoffice, ...over,
  }));
  const wrong = (b: object, over?: object) => of(b, over).issues.map((i) => `${i.path}: ${i.message}`).join("\n");
  const good = { folder: "ui", screens: [{ id: "labels", title: "Labels", file: "ui/l.html" }], cards: [{ id: "todo", title: "To do", file: "ui/t.html" }], buttons: [{ id: "print", title: "Print", on: "order", opens: "labels" }, { id: "sent", title: "Sent", on: "order", action: "sent" }], lists: { order: { columns: ["state", "note"], filters: ["state", "fast"] } } };
  const m = of(good).manifest!;
  assert.deepEqual([listParts(m, "order").columns.map((f) => f.title), listParts(m, "order").filters.map((f) => f.type), listParts(m, "product")], [["State", "Note"], ["choice", "boolean"], { columns: [], filters: [] }]);
  assert.deepEqual(placesOf(m).map((p) => p.key), ["column/order/state", "column/order/note", "filter/order/state", "filter/order/fast", "button/print", "button/sent", "card/todo"]);
  assert.deepEqual(placesOf({}), []);
  assert.equal(wrong({ lists: { order: { columns: ["state"] } } }), "", "without pages there is no folder");
  assert.match(wrong({ buttons: [{ id: "a", title: "A", on: "order" }] }), /buttons\.0: does nothing/);
  assert.match(wrong({ buttons: [{ id: "a", title: "A", on: "order", opens: "labels" }] }), /no screen "labels"/);
  assert.match(wrong({ ...good, buttons: [{ id: "todo", title: "A", on: "order", action: "x" }] }), /buttons\.0\.id: "todo" is used twice/);
  assert.match(wrong({ lists: { order: { filters: ["note"] }, product: { columns: ["state"] } } }), /lists\.order\.filters\.0: "note" can't be a filter[^]*lists\.product\.columns\.0: the addon keeps no value called "state" on products/);
  assert.match(wrong({ cards: [{ id: "a", title: "A", file: "ui/a.html" }] }), /folder: is missing/);
  assert.match(wrong(good, { capabilities: { backoffice: ["screens"] } }), /must include "lists"/);
  assert.match(wrong({ lists: {} }), /lists/);
});

test("a database has its code and its settings, and runs inside OpenShop", () => {
  const of = (over: object) => parseManifest(JSON.stringify({ manifestVersion: 1, id: "acme.store", type: "database", name: "S", version: "1.0.0", developer: { name: "A" }, openshop: "^0.2.4", main: "i.js", settings: "s.json", ...over }));
  assert.deepEqual(of({}).issues, []);
  assert.deepEqual(of({ main: undefined, storage: { collections: { a: {} } }, capabilities: { data: ["orders.read"] } }).issues.map((i) => i.path), ["main", "storage", "capabilities"]);
  assert.match(risksOf(of({}).manifest!)[0].risk, /inside OpenShop itself/);
});

test("values on products can be marked as editable by staff; on other records not yet", () => {
  const f = (record: string) => manifest({ storage: { fields: { [record]: { weight: { type: "integer", title: "Weight (g)", minimum: 0, editable: true }, note: { type: "string" } } } } });
  assert.deepEqual(recordFields(f("product").manifest!, "product").editable, ["weight"]);
  assert.deepEqual(f("order").issues.map((i) => i.path), ["storage.fields.order.weight.editable"]);
});

test("choices can have a text and a price each", () => {
  const r = parseFields({ type: "object", properties: { service: { type: "string", oneOf: [{ const: "a", title: "A", description: "Slow", cents: 0 }, { const: "b" }] }, extras: { type: "array", items: { type: "string", oneOf: [{ const: "x", title: "X" }] } } } }, "form");
  assert.deepEqual(r.issues, []);
  assert.deepEqual(r.fields.map((f) => [f.type, f.type === "table" ? null : f.options]), [["choice", [{ value: "a", label: "A", help: "Slow", cents: 0 }, { value: "b", label: "b" }]], ["choices", [{ value: "x", label: "X" }]]]);
  assert.deepEqual(checkValues(r.fields, { service: "b", extras: ["x"] }).values, { service: "b", extras: ["x"] });
  assert.equal(valueText(r.fields[0], "a"), "A");
  assert.equal(valueText(r.fields[1], ["x"]), "X");
  for (const oneOf of [[], "x", [{ title: "no const" }], [{ const: "a" }, { const: "a" }], [{ const: "a", cents: 1.5 }], [{ const: "a", cents: -1 }], [{ const: "a", colour: "red" }]]) assert.equal(parseFields({ type: "object", properties: { s: { type: "string", oneOf } } }, "form").issues.length, 1, JSON.stringify(oneOf));
});

test("steps and charges in the checkout are declared, with the capabilities the owner sees", () => {
  const steps = [{ id: "delivery", title: "Delivery", after: "acme.other:step" }], charges = [{ kind: "delivery", title: "Delivery" }];
  assert.deepEqual(manifest({ capabilities: { checkout: ["steps", "charges"] }, checkout: { steps, charges } }).issues, []);
  const paths = (over: object) => manifest(over).issues.map((i) => i.path);
  assert.deepEqual(paths({ checkout: { steps, charges } }), ["capabilities.checkout", "capabilities.checkout"]);
  assert.deepEqual(paths({ capabilities: { checkout: ["steps"] } }), ["checkout"], "a capability without anything to use it for");
  assert.deepEqual(paths({ capabilities: { checkout: ["steps"] }, checkout: { steps: [{ id: "a", title: "A", replaces: "address", after: "start" }] } }), ["capabilities.checkout", "checkout.steps.0.after"]);
  assert.deepEqual(paths({ capabilities: { checkout: ["steps"] }, checkout: { steps: [{ id: "a", title: "A", component: "shop/A.svelte" }] } }), ["capabilities.storefront"]);
  assert.deepEqual(paths({ capabilities: { checkout: ["steps"], storefront: ["blocks"] }, checkout: { steps: [{ id: "a", title: "A", component: "../../x/A.svelte" }] } }), ["checkout.steps.0.component"]);
  for (const bad of [{ id: "a", title: "A", component: "A.svelte" }, { id: "a", title: "A", component: "shop/A.js" }, { id: "a", title: "A", replaces: "review" }, { id: "A", title: "A" }, { id: "a", title: "A", after: "../x" }]) assert.ok(paths({ capabilities: { checkout: ["steps"], storefront: ["blocks"] }, checkout: { steps: [bad] } }).length, JSON.stringify(bad));
  assert.deepEqual(paths({ capabilities: { checkout: ["steps", "charges"] }, checkout: { steps: [steps[0], steps[0]], charges: [charges[0], charges[0]] } }), ["checkout.steps.1.id", "checkout.charges.1.kind"]);
  assert.deepEqual(paths({ type: "theme", main: undefined, theme: { layout: "l.astro" }, checkout: { charges }, capabilities: { checkout: ["charges"] } }), ["checkout", "capabilities.checkout"]);
});
