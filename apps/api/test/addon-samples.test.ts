// The sample addons of docs/test-guide, with the pretend carrier: what a person following the guide would see.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sampleZips } from "../../../scripts/build-sample-addons.ts";
import { b64, entries, zip, type Files } from "./addon-helpers.ts";
import { make } from "./catalogue-helpers.ts";
import { HOME, visitor } from "./shop-helpers.ts";

const GUIDE = new URL("../../../docs/test-guide/addons/", import.meta.url);
const PORT = 20_000 + Math.floor(Math.random() * 20_000), HOST = `localhost:${PORT}`;
const carrier = spawn(process.execPath, [new URL("../../../examples/demo-carrier/server.mjs", import.meta.url).pathname], { env: { ...process.env, PORT: String(PORT) }, stdio: ["ignore", "pipe", "inherit"] });
await new Promise((ok) => carrier.stdout.once("data", ok));
const addons = { dir: join(mkdtempSync(join(tmpdir(), "addons-")), "addons"), npm: { blocked: [], audit: "off" as const }, secrets: { key: "a-test-key-that-is-long-enough", file: "unused" } };
const m = await make({ addons });
after(async () => { await m.app.close(); carrier.kill(); });

const until = async <T>(what: string, fn: () => Promise<T | false | null | undefined>): Promise<T> => { for (const end = Date.now() + 15_000; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) { const v = await fn(); if (v) return v; } throw new Error(`timeout: ${what}`); };
const setMode = (mode: string) => fetch(`http://${HOST}/mode`, { method: "POST", body: `mode=${mode}`, redirect: "manual" });
const page = async () => (await fetch(`http://${HOST}/`)).text();

test("the zips of the test guide are built from the samples as they are now", () => {
  const now = sampleZips();
  assert.deepEqual(readdirSync(GUIDE).sort(), Object.keys(now).sort());
  // Compared by what is inside, not by the compressed bytes: those depend on the zlib build of the machine.
  for (const [name, z] of Object.entries(now)) assert.deepEqual(entries(readFileSync(new URL(name, GUIDE))), entries(z), `${name} is out of date: node scripts/build-sample-addons.ts`);
});

test("entries() reads back what zip() wrote, and tells different contents apart", () => {
  const a = entries(zip({ "a.txt": "one", "dir/b.txt": "two" }));
  assert.deepEqual(a, new Map([["a.txt", Buffer.from("one")], ["dir/b.txt", Buffer.from("two")]]));
  assert.notDeepEqual(a, entries(zip({ "a.txt": "one", "dir/b.txt": "TWO" })));
  assert.notDeepEqual(a, entries(zip({ "a.txt": "one" })));
});

test("the sample carrier addon, from installing to removing", async () => {
  // The same addon with this test's port, and without its npm package (no registry here).
  const files = (id: string): Files => {
    const dir = new URL(`../../../examples/addons/${id}/`, import.meta.url);
    return Object.fromEntries([...readdirSync(dir), ...["ui", "shop"].filter((d) => existsSync(new URL(d, dir))).flatMap((d) => readdirSync(new URL(`${d}/`, dir)).map((f) => `${d}/${f}`))].filter((f) => !/^(package|node_modules|(ui|shop)$)/.test(f)).map((f) => [f, readFileSync(new URL(f, dir), "utf8").replaceAll("localhost:4010", HOST).replace('import ms from "ms";', "const ms = (n) => `${n}ms`;")]));
  };
  const install = async (id: string) => {
    const z = b64(zip({ ...files(id), "package.json": '{"type":"module"}' })), risks = (await m.api("POST", "/api/addons/review", { zip: z })).json().risks.map((r: { id: string }) => r.id);
    const r = await m.api("POST", "/api/addons", { zip: z, accept: risks });
    assert.equal(r.statusCode, 201, r.body);
    return r.json();
  };
  const A = "/api/addons/acme.parcel";
  const save = async (values: object, apiKey?: string) => m.api("PUT", `${A}/settings`, { values, secrets: apiKey ? { apiKey } : {}, version: (await m.api("GET", `${A}/settings`)).json().version });
  assert.equal((await install("acme.parcel")).status, "waiting");
  assert.match((await save({ senderEmail: "shop@x.io" }, "wrong-key")).json().error, /Acme doesn't know this API key/);
  const box = { name: "S", maxItems: 2 };
  assert.match((await save({ senderEmail: "shop@x.io", boxes: [box, box] }, "acme-demo-key")).json().error, /two boxes have the same name/);
  assert.equal((await save({ senderEmail: "shop@x.io", service: "express", boxes: [box], createFor: ["small"] }, "acme-demo-key")).json().addon.status, "on");
  assert.match(await page(), /Connected shops: <b>shop@x\.io/);

  const p = await m.product({ name: "Mug", price: 20, stock: 50 });
  const place = (qty: number) => m.app.inject({ method: "POST", url: "/api/shop/orders", payload: { items: [{ productId: p.id, qty }], customer: { name: "Ann", email: "a@b.io" }, delivery: HOME, answers: { "acme.parcel:delivery": { service: "standard" } } } });
  const order = async (qty: number) => { const r = await place(qty); assert.equal(r.statusCode, 201, r.body); return r.json().id as string; };

  // In the checkout: prices by weight and country, and an end to it where Acme doesn't go.
  const v = visitor(m.app);
  await v.add(p.id, 1);
  let co = await v.details("a@b.io");
  const options = () => co.steps[2].fields[0].options.map((o: { label: string; cents: number }) => [o.label, o.cents]);
  assert.deepEqual(options(), [["Standard", 490], ["Express", 1040]]);
  co = await v.answer("acme.parcel:delivery", { service: "express", note: "Ring twice" });
  assert.deepEqual([co.ready, co.charges, co.payCents], [true, [{ kind: "delivery", option: "express", label: "Delivery, express", cents: 1040 }], 3040]);
  co = await v.answer("address", { ...HOME, country: "DE", postcode: "10115", city: "Berlin" });
  assert.deepEqual([co.ready, options()], [false, [["Standard", 990]]]);
  co = await v.answer("address", { ...HOME, country: "AQ", postcode: "1", city: "McMurdo" });
  assert.equal(co.steps[2].error, "Acme doesn't deliver to this country.");
  co = await v.answer("address", HOME);
  const express = (await v.place(co.quote)).json().id;
  await until("the service the customer chose", async () => (await page()).includes(`${express.slice(0, 8)}</td><td>Ann, PT</td><td>express`));
  const fields = async (id: string) => { const o = (await m.api("GET", "/api/orders")).json().find((x: { id: string }) => x.id === id); return Object.fromEntries((o.addons?.[0]?.items ?? []).map((i: { title: string; value: string }) => [i.title, i.value])); };
  const a = await order(1);
  const f = await until("shipment on the order", async () => { const x = await fields(a); return x.Shipment && x; });
  assert.match(f.Shipment, /^ACME-\d+$/);
  const big = await order(5);
  await until("big order skipped", async () => (await m.api("GET", `${A}/log`)).body.includes("isn't one you chose"));
  assert.deepEqual(await fields(big), {});

  await setMode("down");
  assert.equal((await place(2)).statusCode, 503, "no price without Acme: nobody can order");
  assert.equal((await save({ senderEmail: "shop@x.io", service: "express", boxes: [box], createFor: ["small"], priceWithoutAcme: 6.9 })).statusCode, 422, "it can't check the settings either");
  assert.equal((await m.api("PUT", `${A}/settings`, { values: { senderEmail: "shop@x.io", service: "express", boxes: [box], createFor: ["small"], priceWithoutAcme: 6.9 }, secrets: {}, version: (await m.api("GET", `${A}/settings`)).json().version, skipCheck: true })).statusCode, 200);
  const b = await order(1);
  assert.equal((await m.db.orders.get(b))!.chargesTotal, 6.9);
  await until("failed", async () => (await m.api("GET", `${A}/events`)).json().items.some((e: { error: string | null }) => e.error === "Acme answered 503"));
  assert.equal((await m.db.orders.get(b))!.status, "pending", "the order itself isn't affected");
  await setMode("working");
  await m.api("POST", `${A}/events/retry`);
  await until("made up for", async () => (await fields(b)).Shipment);
  await m.api("PATCH", `/api/orders/${a}`, { status: "cancelled" });
  await until("cancelled", async () => (await fields(a)).State === "cancelled");

  // Its pages: the list, and the button for an order it wasn't told about (the big one).
  const act = async (view: string, action: string, recordId: string | null, input: unknown = null) => { const r = await m.api("POST", `/api/addon-views/acme.parcel/${view}/call`, { action, input, recordId }); return r.json().value ?? r.json().error; };
  assert.deepEqual((await act("delivery", "delivery", big)).shipmentId, null);
  const made = await act("delivery", "createShipment", big);
  assert.match(made, /^ACME-/);
  assert.equal(await act("delivery", "createShipment", big), made, "pressing twice makes one shipment");
  assert.equal((await fields(big)).Shipment, made);
  assert.equal((await act("shipments", "listShipments", null, { state: "open" })).length, 3);
  assert.equal(await act("shipments", "trackAll", null), 3);
  assert.equal((await fields(big)).State, "collected");
  await m.api("PATCH", `/api/products/${p.id}`, { addonValues: { "acme.parcel": { weight: 350 } } });
  assert.equal((await act("delivery", "delivery", big)).grams, 5 * 350);
  assert.equal(await act("delivery", "createShipment", a), "This order was cancelled.");

  assert.equal((await m.api("DELETE", A)).json().notice, null);
  assert.match(await page(), /Connected shops: <b>none/);
  await install("acme.parcel");
  assert.match((await m.api("GET", `${A}/log`)).body, /Welcome back/);
  assert.equal((await m.api("GET", A)).json().status, "waiting", "the key has to be typed again");

  // Gift wrapping comes after delivery, and after the address when there is no delivery; pickup takes its place.
  await install("acme.gift");
  await v.add(p.id, 1);
  co = await v.details("a@b.io");
  assert.deepEqual([co.steps.map((s: { id: string }) => s.id), co.steps[2].component, co.steps[2].data.papers.length], [["contact", "address", "acme.gift:wrapping"], true, 3]);
  co = await v.answer("acme.gift:wrapping", { paper: "night", card: "For you" });
  assert.deepEqual(co.charges, [{ kind: "wrapping", label: "Gift wrapping, night blue", cents: 250 }]);
  await install("acme.pickup");
  co = await v.answer("acme.pickup:where", { shop: "ribeira", day: "later" });
  assert.deepEqual([co.steps.map((s: { id: string }) => s.id), co.ready], [["contact", "acme.pickup:where", "acme.gift:wrapping"], true]);
  const collected = (await m.db.orders.get((await v.place(co.quote)).json().id))!;
  assert.deepEqual([collected.customer.address, collected.total, collected.answers!.length], ["Cais da Ribeira 5\n4050-509 Porto\nPortugal", 22.5, 2]);

  await install("acme.troublemaker");
  for (const onSave of ["snoop", "network", "shop", "kill"]) {
    const r = await m.api("PUT", "/api/addons/acme.troublemaker/settings", { values: { onSave }, version: (await m.api("GET", "/api/addons/acme.troublemaker/settings")).json().version });
    assert.equal(r.statusCode, 422);
    assert.match(r.json().error, /blocked/);
    assert.doesNotMatch(r.json().error, /IT WORKED/);
  }
});
