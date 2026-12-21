import { after, test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { addonConfig } from "../src/addons/config.ts";
import type { AddonConfig } from "../src/addons/types.ts";
import { addonFiles, b64, registry, zip, type Files } from "./addon-helpers.ts";
import type { DataStore } from "@openshop/db";
import { make } from "./catalogue-helpers.ts";
import { intercepted, memoryStore } from "./store.ts";

const npm: AddonConfig["npm"] = { blocked: [], audit: "off" };
const secrets = { key: "a-test-key-that-is-long-enough" };
async function setup(over: Partial<AddonConfig> = {}, store?: DataStore) {
  const dir = over.dir ?? join(mkdtempSync(join(tmpdir(), "addons-")), "addons");
  const m = await make({ addons: { dir, npm, secrets: { ...secrets, file: "unused" }, ...over } }, store);
  const send = (files: Files | Buffer, body: object = {}) => m.api("POST", "/api/addons", { zip: b64(Buffer.isBuffer(files) ? files : zip(files)), ...body });
  const review = (files: Files | Buffer) => m.api("POST", "/api/addons/review", { zip: b64(Buffer.isBuffer(files) ? files : zip(files)) });
  const put = (folder: string, files: Files) => { for (const [p, v] of Object.entries(files)) { mkdirSync(dirname(join(dir, folder, p)), { recursive: true }); writeFileSync(join(dir, folder, p), v); } };
  const get = async (id = "acme.parcel") => (await m.api("GET", `/api/addons/${id}`)).json();
  const history = async () => (await m.db.audit.find({ entity: "addon" }, { sort: { at: 1 } })).map((a) => a.action);
  return { ...m, dir, send, review, put, get, history };
}
const left = (dir: string) => (existsSync(dir) ? readdirSync(dir).sort() : []);

// ------------------------------------------------------------------ zip

test("a zip is reviewed (nothing changes), then installed: files in place, recorded, in the history", async () => {
  const s = await setup();
  const files = addonFiles({ capabilities: { network: ["api.acme.dev"], checkout: ["charges"] }, checkout: { charges: [{ kind: "delivery", title: "Delivery" }] } }, { "index.js": "export default { checkout() {} };", "lib/rates.js": "export const rates = [];" });
  const r = await s.review(files);
  assert.equal(r.statusCode, 200, r.body);
  assert.deepEqual([r.json().action, r.json().files, r.json().risks, r.json().capabilities.map((c: { id: string }) => c.id)], ["install", 3, [], ["network:api.acme.dev", "checkout:charges"]]);
  assert.equal(existsSync(s.dir), false, "a review writes nothing to the addons folder");
  assert.equal((await s.api("GET", "/api/addons")).json().items.length, 0);

  const i = await s.send(files, { fingerprint: r.json().fingerprint });
  assert.equal(i.statusCode, 201, i.body);
  assert.deepEqual([i.json().status, i.json().source, i.json().edited], ["on", "zip", false]);
  assert.equal(readFileSync(join(s.dir, "acme.parcel/lib/rates.js"), "utf8"), "export const rates = [];");
  assert.deepEqual(left(s.dir), ["acme.parcel"]);
  const list = (await s.api("GET", "/api/addons")).json();
  assert.deepEqual([list.items.length, list.folders, list.developerMode], [1, [], false]);
  const [entry] = await s.db.audit.find({ entity: "addon" });
  assert.equal((entry.after as { version: string }).version, "1.0.0");
  assert.equal((await s.review(files)).json().action, "unchanged");
});

test("zips made by wrapping the folder, or on a Mac, work too", async () => {
  const s = await setup();
  const wrapped = Object.fromEntries(Object.entries(addonFiles()).map(([k, v]) => [`acme-parcel-main/${k}`, v]));
  assert.equal((await s.send({ ...wrapped, "__MACOSX/acme-parcel-main/._index.js": "x", "acme-parcel-main/.DS_Store": "x" })).statusCode, 201);
  assert.deepEqual(left(join(s.dir, "acme.parcel")), ["index.js", "openshop.addon.json"]);
});

test("hostile and broken zips are refused, and leave nothing behind", async () => {
  const s = await setup();
  const ok = addonFiles();
  const cases: [string, Buffer, RegExp][] = [
    ["not a zip", Buffer.from("hello"), /isn't a zip/],
    ["path out of the folder", zip({ ...ok, "../../evil.js": "x" }), /can't be read safely/],
    ["absolute path", zip({ ...ok, "/etc/evil": "x" }), /can't be read safely/],
    ["backslash path", zip({ ...ok, "..\\evil.js": "x" }), /can't be read safely/],
    ["link", zip({ ...ok, passwd: "/etc/passwd" }, { symlink: ["passwd"] }), /contains a link/],
    ["same name twice", zip([...Object.entries(ok), ["A.js", "1"], ["a.js", "2"]]), /twice/],
    ["password", zip(ok, { encrypted: true }), /password/],
    ["declares more than the limit", zip({ ...ok, big: "x" }, { claim: { big: 4e9 } }), /too big/],
    ["declares less than it holds", zip({ ...ok, big: "x".repeat(1e6) }, { claim: { big: 10 } }), /can't be unpacked/],
    ["too many files", zip(Object.fromEntries([...Object.entries(ok), ...Array.from({ length: 5001 }, (_, i) => [`f${i}`, ""])])), /too big/],
    ["node_modules", zip({ ...ok, "node_modules/x/index.js": "x" }), /Leave node_modules out/],
    ["git data", zip({ ...ok, ".git/config": "x" }), /\.git/],
    ["no manifest", zip({ "index.js": "x" }), /no openshop\.addon\.json/],
    ["two folders", zip({ "a/openshop.addon.json": "{}", "b/x.js": "" }), /no openshop\.addon\.json/],
  ];
  for (const [name, z, message] of cases) {
    for (const r of [await s.review(z), await s.send(z)]) {
      assert.equal(r.statusCode, 400, `${name}: ${r.statusCode} ${r.body}`);
      assert.match(r.json().error, message, name);
    }
    assert.deepEqual(left(s.dir), [], name);
  }
  assert.equal(await s.db.addons.count(), 0);
});

test("manifest mistakes are listed for the developer, including files that don't exist", async () => {
  const s = await setup();
  const r = await s.review({ "openshop.addon.json": JSON.stringify({ ...JSON.parse(addonFiles()["openshop.addon.json"] as string), colour: 1, openshop: "^9.0.0" }) });
  assert.deepEqual([r.statusCode, r.json().code, r.json().issues.map((i: { path: string }) => i.path)], [400, "invalid_manifest", ["colour"]]);
  assert.match((await s.review(addonFiles({ openshop: "^9.0.0" }))).json().issues[0].message, /needs addon API \^9/);
  assert.match((await s.review(addonFiles({ main: "dist/gone.js" }))).json().issues[0].message, /no file "dist\/gone\.js"/);
  assert.match((await s.review(addonFiles({ settings: "s.json" }, { "s.json": "{" }))).json().issues[0].message, /isn't valid JSON/);
  assert.match((await s.review(addonFiles({ settings: "s.json" }, { "s.json": "[]" }))).json().issues[0].message, /JSON Schema/);
});

test("the request itself: one source, clean base64, size limit", async () => {
  const s = await setup();
  const z = b64(zip(addonFiles()));
  for (const body of [{}, { zip: z, folder: "acme.parcel" }, { zip: `data:application/zip;base64,${z}` }, { zip: "not base64!" }, { zip: z, force: true }, { zip: 3 }]) assert.equal((await s.api("POST", "/api/addons", body)).statusCode, 400, JSON.stringify(body).slice(0, 60));
  assert.equal((await s.api("POST", "/api/addons/review", { zip: "A".repeat(30 * 1024 * 1024) })).statusCode, 413);
  // A zip well above the 1 MB limit of the other routes.
  const r = await s.send(addonFiles({}, { "photo.bin": Buffer.from(Array.from({ length: 3e6 }, () => Math.random() * 256)) }));
  assert.equal(r.statusCode, 201, r.body);
});

// ------------------------------------------------------------------ risks

test("things that could do harm have to be accepted one by one; who accepted what is kept", async () => {
  const s = await setup();
  const files = addonFiles({ capabilities: { data: ["orders.read", "carts.read"], network: ["*"] } });
  const refused = await s.send(files);
  assert.deepEqual([refused.statusCode, refused.json().code, refused.json().risks.map((r: { id: string }) => r.id)], [409, "risks_not_accepted", ["network:*", "data:orders.read"]]);
  assert.equal((await s.send(files, { accept: ["network:*"] })).statusCode, 409, "one of two isn't enough");
  assert.deepEqual(left(s.dir), []);
  const r = await s.send(files, { accept: ["network:*", "data:orders.read", "backoffice:scripts"] });
  assert.equal(r.statusCode, 201, r.body);
  const owner = (await s.db.users.find({}))[0].id;
  assert.deepEqual(r.json().acceptedRisks.map((x: { id: string; by: string; version: string }) => [x.id, x.by, x.version]), [["network:*", owner, "1.0.0"], ["data:orders.read", owner, "1.0.0"]], "only what it asks for is recorded");

  // An upgrade asks only for what is new, and marks it.
  const next = addonFiles({ version: "1.1.0", capabilities: { data: ["orders.read", "customers.read"], network: ["*"] } });
  const rev = (await s.review(next)).json();
  assert.deepEqual([rev.action, rev.installedVersion, rev.risks.map((x: { id: string }) => x.id)], ["upgrade", "1.0.0", ["data:customers.read"]]);
  assert.deepEqual(rev.capabilities.filter((c: { isNew: boolean }) => c.isNew).map((c: { id: string }) => c.id), ["data:customers.read"]);
  assert.equal((await s.send(next)).statusCode, 409);
  assert.equal((await s.get()).manifest.version, "1.0.0", "a refused upgrade leaves the installed version alone");
  assert.equal((await s.get()).status, "on");
  const up = await s.send(next, { accept: ["data:customers.read"] });
  assert.deepEqual([up.statusCode, up.json().manifest.version, up.json().version], [200, "1.1.0", 2]);
  assert.deepEqual(up.json().acceptedRisks.map((x: { version: string }) => x.version), ["1.0.0", "1.0.0", "1.1.0"]);

  // Going back is a risk of its own. What a version no longer asks for is forgotten, so it is asked again later.
  const back = (await s.send(files)).json();
  assert.deepEqual(back.risks.map((x: { id: string }) => x.id), ["downgrade:1.1.0-1.0.0"]);
  assert.equal((await s.send(files, { accept: ["downgrade:1.1.0-1.0.0"] })).statusCode, 200);
  assert.equal((await s.send(next)).json().code, "risks_not_accepted");
  assert.deepEqual(await s.history(), ["install", "upgrade", "downgrade"]);
});

test("what was reviewed is what is installed", async () => {
  const s = await setup();
  const { fingerprint } = (await s.review(addonFiles())).json();
  const other = await s.send(addonFiles({}, { "index.js": "evil()" }), { fingerprint });
  assert.deepEqual([other.statusCode, other.json().code], [409, "package_changed"]);
  s.put("acme.parcel", addonFiles());
  const f = (await s.api("POST", "/api/addons/review", { folder: "acme.parcel" })).json().fingerprint;
  appendFileSync(join(s.dir, "acme.parcel/index.js"), "// edited");
  assert.equal((await s.api("POST", "/api/addons", { folder: "acme.parcel", fingerprint: f })).json().code, "package_changed");
});

// ------------------------------------------------------------------ folders

test("a folder alone does nothing; registering it installs it; removing it leaves the folder", async () => {
  const s = await setup();
  s.put("acme.parcel", addonFiles());
  s.put("acme.broken", { "openshop.addon.json": "{}" });
  s.put("acme.renamed", addonFiles());
  s.put("My Addon", addonFiles());
  const before = (await s.api("GET", "/api/addons")).json();
  assert.deepEqual(before.items, []);
  assert.deepEqual(before.folders.map((f: { folder: string; problem: string | null }) => [f.folder, !!f.problem]), [["My Addon", true], ["acme.broken", true], ["acme.parcel", false], ["acme.renamed", true]]);
  const r = await s.api("POST", "/api/addons", { folder: "acme.parcel" });
  assert.deepEqual([r.statusCode, r.json().source, r.json().status], [201, "folder", "on"]);
  // A zip never overwrites files someone else put there.
  const z = await s.send(addonFiles({ version: "2.0.0" }));
  assert.deepEqual([z.statusCode, z.json().code], [409, "folder_exists"]);
  assert.equal((await s.api("DELETE", "/api/addons/acme.parcel")).statusCode, 200);
  assert.equal(existsSync(join(s.dir, "acme.parcel/index.js")), true, "the folder isn't OpenShop's to delete");
  assert.equal((await s.send(addonFiles())).json().code, "folder_exists");
  for (const folder of ["../addons", "..", ".", "acme.parcel/..", "/etc", "gone.addon", ".staging"]) assert.equal((await s.api("POST", "/api/addons", { folder })).statusCode, 404, folder);
  assert.equal((await s.api("POST", "/api/addons", { folder: "acme.renamed" })).json().code, "folder_name");
});

test("a linked folder only counts in developer mode", async () => {
  const real = mkdtempSync(join(tmpdir(), "dev-"));
  for (const [p, v] of Object.entries(addonFiles())) writeFileSync(join(real, p), v);
  mkdirSync(join(real, ".git")); writeFileSync(join(real, ".git/HEAD"), "x");
  for (const developerMode of [false, true]) {
    const s = await setup({ developerMode });
    mkdirSync(s.dir, { recursive: true });
    symlinkSync(real, join(s.dir, "acme.parcel"));
    assert.equal((await s.api("POST", "/api/addons", { folder: "acme.parcel" })).statusCode, developerMode ? 201 : 404);
  }
});

// ------------------------------------------------------------------ changes on disk

test("edited files stop an addon until it is registered again; developer mode only marks it", async () => {
  const s = await setup();
  await s.send(addonFiles());
  const file = join(s.dir, "acme.parcel/index.js"), original = readFileSync(file);
  appendFileSync(file, "\n// changed by hand");
  assert.deepEqual([(await s.get()).status, (await s.get()).edited], ["changed", true]);
  writeFileSync(file, original);
  assert.equal((await s.get()).status, "on", "putting the file back is enough");
  writeFileSync(join(s.dir, "acme.parcel/extra.js"), "");
  assert.equal((await s.get()).status, "changed", "a new file counts");

  const dev = await make({ addons: { dir: s.dir, npm, secrets: { ...secrets, file: "unused" }, developerMode: true } });
  await dev.db.addons.insert((await s.db.addons.get("acme.parcel"))!);
  const d = (await dev.api("GET", "/api/addons/acme.parcel")).json();
  assert.deepEqual([d.status, d.edited], ["on", true]);

  const r = await s.api("POST", "/api/addons", { folder: "acme.parcel" });
  assert.deepEqual([r.statusCode, r.json().status, r.json().source], [200, "on", "folder"], "hand-edited files are the person's from now on");
  rmSync(join(s.dir, "acme.parcel"), { recursive: true });
  assert.equal((await s.get()).status, "missing");
  assert.equal((await s.api("DELETE", "/api/addons/acme.parcel")).statusCode, 200, "removing works without the files");
  assert.equal((await s.api("DELETE", "/api/addons/acme.parcel")).statusCode, 404);
  assert.deepEqual(await s.history(), ["install", "replace", "uninstall"]);
});

test("removing a zip addon removes its files, and it can be installed again from the start", async () => {
  const s = await setup();
  const files = addonFiles({ capabilities: { data: ["orders.read"] } });
  await s.send(files, { accept: ["data:orders.read"] });
  await s.api("DELETE", "/api/addons/acme.parcel");
  assert.deepEqual(left(s.dir), []);
  assert.equal((await s.send(files)).json().code, "risks_not_accepted", "acceptance doesn't outlive the addon");
});

test("an addon made for an addon API this OpenShop no longer has is incompatible, not running", async () => {
  const s = await setup();
  await s.send(addonFiles());
  const a = (await s.db.addons.get("acme.parcel"))!;
  await s.db.addons.update(a.id, { manifest: { ...a.manifest, openshop: "^0.0.1" } });
  assert.equal((await s.get()).status, "incompatible");
});

// ------------------------------------------------------------------ interruptions and concurrency

test("one change at a time; a crashed one gives way and its leftovers are cleaned up", async () => {
  const s = await setup();
  await s.db.locks.insert({ id: "addons", holder: "another-server", expiresAt: new Date(Date.now() + 60_000).toISOString() });
  assert.deepEqual([(await s.send(addonFiles())).json().code, (await s.api("DELETE", "/api/addons/x.y")).json().code], ["busy", "busy"]);
  mkdirSync(join(s.dir, ".staging/another-server/old"), { recursive: true });
  await s.db.locks.update("addons", { expiresAt: new Date(0).toISOString() });
  assert.equal((await s.send(addonFiles())).statusCode, 201);
  assert.deepEqual(left(s.dir), ["acme.parcel"]);
  const both = await Promise.all([s.send(addonFiles({ version: "1.1.0" })), s.send(addonFiles({ version: "1.2.0" }))]);
  assert.deepEqual(both.map((r) => r.statusCode).sort(), [200, 409]);
  assert.equal((await s.get()).status, "on");
});

test("if recording fails, the previous version is put back", async () => {
  let fail = false;
  const s = await setup({}, intercepted(memoryStore(), (c, m) => (fail && c === "addons" && m === "updateWhere" ? Promise.resolve(null) : undefined)));
  await s.send(addonFiles());
  fail = true;
  assert.equal((await s.send(addonFiles({ version: "2.0.0" }))).json().code, "conflict");
  fail = false;
  assert.deepEqual([(await s.get()).manifest.version, (await s.get()).status], ["1.0.0", "on"]);
  assert.deepEqual(left(s.dir), ["acme.parcel"]);
});

// ------------------------------------------------------------------ dependencies

const reg = await registry({
  "tiny-lib": { "1.0.0": { "index.js": "module.exports = 'tiny 1'; // " + "x".repeat(5000) }, "1.1.0": { "index.js": "module.exports = 'tiny 1.1'" } },
  "other-lib": { "2.0.0": { "index.js": "module.exports = 'other'" } },
  "script-lib": { "1.0.0": { "index.js": "1", "package.json": JSON.stringify({ name: "script-lib", version: "1.0.0", scripts: { install: "node -e \"require('fs').writeFileSync('RAN','1')\"" }, hasInstallScript: true }) } },
});
after(() => reg.close());
const withNpm = (over: Partial<AddonConfig["npm"]> = {}) => setup({ npm: { registry: reg.url, blocked: [], audit: "off", ...over } });

test("dependencies are downloaded at installation, exactly as locked, only from this server's registry", async () => {
  const s = await withNpm();
  const files = addonFiles({}, { ...reg.lockFor({ "tiny-lib": "1.0.0" }), ".npmrc": "registry=https://evil.example/" });
  assert.deepEqual((await s.review(files)).json().dependencies, [{ name: "tiny-lib", version: "1.0.0" }]);
  const r = await s.send(files);
  assert.equal(r.statusCode, 201, r.body);
  assert.match(readFileSync(join(s.dir, "acme.parcel/node_modules/tiny-lib/index.js"), "utf8"), /tiny 1/);
  assert.ok(reg.requests.some((x) => x === "GET /tiny-lib/-/tiny-lib-1.0.0.tgz"), "the lockfile says registry.npmjs.org; this server's registry was used");
  assert.deepEqual([r.json().status, r.json().dependencies.length], ["on", 1]);
  appendFileSync(join(s.dir, "acme.parcel/node_modules/tiny-lib/index.js"), "evil()");
  assert.equal((await s.get()).status, "changed", "a changed dependency stops the addon too");
  // Installing again repairs it, and never takes the changed file from the shared store.
  assert.equal((await s.send(files)).json().status, "on");
  assert.doesNotMatch(readFileSync(join(s.dir, "acme.parcel/node_modules/tiny-lib/index.js"), "utf8"), /evil/);
});

test("addons that use the same packages share the files on disk, and clean up after themselves", async () => {
  const s = await withNpm();
  const deps = reg.lockFor({ "tiny-lib": "1.0.0" });
  await s.send(addonFiles({}, deps));
  await s.send(addonFiles({ id: "acme.second" }, deps));
  const inode = (a: string) => statSync(join(s.dir, a, "node_modules/tiny-lib/index.js")).ino;
  assert.equal(inode("acme.parcel"), inode("acme.second"));
  await s.api("DELETE", "/api/addons/acme.parcel");
  assert.equal((await s.get("acme.second")).status, "on", "the other addon keeps its files");
  await s.api("DELETE", "/api/addons/acme.second");
  assert.deepEqual(readdirSync(join(s.dir, ".store")), []);
});

test("lockfiles that would install something else than they say are refused", async () => {
  const s = await withNpm();
  const one = { "tiny-lib": "1.0.0" };
  const cases: [string, Files, RegExp][] = [
    ["no lockfile", { "package.json": reg.lockFor(one)["package.json"] }, /is missing/],
    ["no checksum", reg.lockFor(one, (e) => { delete e.integrity; }), /checksum/],
    ["another package behind the name", reg.lockFor(one, (e) => { e.resolved = "https://registry.npmjs.org/other-lib/-/other-lib-2.0.0.tgz"; }), /different package/],
    ["another version than it says", reg.lockFor(one, (e) => { e.resolved = "https://registry.npmjs.org/tiny-lib/-/tiny-lib-1.1.0.tgz"; }), /different package/],
    ["a git repository", reg.lockFor(one, (e) => { e.resolved = "git+ssh://git@github.com/x/y.git#abc"; }), /only packages from an npm registry/],
    ["a file on the server", reg.lockFor(one, (e) => { e.resolved = "file:../../../etc"; }), /only packages from an npm registry/],
    ["a link", reg.lockFor(one, (e) => { e.link = true; }), /only packages from an npm registry/],
    ["old format", { ...reg.lockFor(one), "package-lock.json": JSON.stringify({ lockfileVersion: 1, dependencies: {} }) }, /npm 7/],
    ["not JSON", { ...reg.lockFor(one), "package-lock.json": "{" }, /valid JSON/],
  ];
  for (const [name, files, message] of cases) {
    const r = await s.send(addonFiles({}, files));
    assert.deepEqual([r.statusCode, r.json().code], [400, "bad_dependencies"], `${name}: ${r.body}`);
    assert.match(r.json().issues[0].message, message, name);
  }
  // Wrong contents for the checksum, and a real dependency marked as a development one: npm or the check after it refuse.
  for (const patch of [(e: Record<string, unknown>) => { e.integrity = "sha512-AAAA"; }, (e: Record<string, unknown>) => { e.dev = true; }]) {
    const r = await s.send(addonFiles({}, reg.lockFor(one, patch)));
    assert.ok(["npm_failed", "bad_dependencies"].includes(r.json().code), r.body);
  }
  assert.deepEqual(left(s.dir).filter((x) => x !== ".store"), []);
  assert.equal(await s.db.addons.count(), 0);
});

test("the registry being down fails cleanly: nothing installed, an upgrade keeps the old version", async () => {
  const s = await withNpm();
  await s.send(addonFiles());
  reg.state.down = true;
  try {
    const r = await s.send(addonFiles({ version: "1.1.0" }, reg.lockFor({ "other-lib": "2.0.0" })));
    assert.deepEqual([r.statusCode, r.json().code], [502, "npm_failed"]);
  } finally { reg.state.down = false; }
  assert.deepEqual([(await s.get()).manifest.version, (await s.get()).status], ["1.0.0", "on"]);
});

test("install scripts of dependencies never run", async () => {
  const s = await withNpm();
  const r = await s.send(addonFiles({}, reg.lockFor({ "script-lib": "1.0.0" }, (e) => { e.hasInstallScript = true; })));
  assert.equal(r.statusCode, 201, r.body);
  assert.deepEqual(left(join(s.dir, "acme.parcel/node_modules/script-lib")), ["index.js", "package.json"]);
});

test("whoever runs the server can block packages, also behind another name", async () => {
  const s = await withNpm({ blocked: addonConfig({ ADDON_NPM_BLOCK: "tiny-lib@<1.1.0, @bad/thing" }).npm.blocked });
  const r = await s.review(addonFiles({}, reg.lockFor({ "tiny-lib": "1.0.0" })));
  assert.deepEqual([r.statusCode, r.json().code], [403, "blocked_dependency"]);
  const alias = reg.lockFor({ harmless: "1.0.0" }, (e) => { e.name = "tiny-lib"; e.resolved = "https://registry.npmjs.org/tiny-lib/-/tiny-lib-1.0.0.tgz"; });
  assert.equal((await s.review(addonFiles({}, alias))).json().code, "blocked_dependency");
  assert.equal((await s.review(addonFiles({}, reg.lockFor({ "tiny-lib": "1.1.0" })))).statusCode, 200);
});

test("known security problems: warned about and accepted, blocked, or not checkable", async () => {
  const files = addonFiles({}, reg.lockFor({ "tiny-lib": "1.0.0" }));
  const advisory = (n: number, severity: string) => ({ id: n, url: `https://github.com/advisories/GHSA-${n}`, title: `Problem ${n}`, severity, vulnerable_versions: "<2.0.0" });
  const [warn, block] = [await withNpm({ audit: "warn" }), await withNpm({ audit: "block" })];
  try {
    reg.state.advisories = {};
    assert.deepEqual([(await warn.review(files)).json().risks, (await warn.review(files)).json().notes], [[], []]);
    reg.state.advisories = { "tiny-lib": [advisory(1, "high")] };
    const r = (await warn.review(files)).json();
    assert.equal(r.risks.length, 1);
    assert.match(r.risks[0].risk, /tiny-lib: Problem 1 \(high\)/);
    assert.equal((await warn.send(files)).statusCode, 409);
    assert.equal((await warn.send(files, { accept: [r.risks[0].id] })).statusCode, 201);
    assert.deepEqual((await warn.review(addonFiles({ version: "1.0.1" }, reg.lockFor({ "tiny-lib": "1.0.0" })))).json().risks, [], "the same problem isn't asked twice");
    reg.state.advisories = { "tiny-lib": [advisory(1, "high"), advisory(2, "low")] };
    assert.equal((await warn.review(files)).json().risks.length, 1, "a new problem is");
    assert.deepEqual([(await block.review(files)).statusCode, (await block.review(files)).json().code], [403, "vulnerable_dependency"]);
    reg.state.advisories = { "tiny-lib": [advisory(2, "low")] };
    assert.equal((await block.review(files)).json().risks.length, 1, "less serious ones can still be accepted");
    reg.state.advisories = null;
    assert.match((await warn.review(files)).json().notes[0], /couldn't be checked/);
    assert.deepEqual([(await block.review(files)).statusCode, (await block.review(files)).json().code], [503, "audit_unavailable"]);
  } finally { reg.state.advisories = {}; }
});

test("npm gets none of the server's secrets", async () => {
  const bin = mkdtempSync(join(tmpdir(), "fake-npm-")), seen = join(bin, "env.json");
  writeFileSync(join(bin, "npm"), `#!${process.execPath}\nrequire("fs").writeFileSync(${JSON.stringify(seen)}, JSON.stringify(process.env)); process.exit(1);`, { mode: 0o755 });
  const node = join(bin, "node"); symlinkSync(process.execPath, node);
  const old = { PATH: process.env.PATH, execPath: process.execPath };
  process.env.AUTH_SECRET = "very-secret"; process.env.MONGO_URL = "mongodb://secret"; process.env.PATH = `${bin}:${old.PATH}`;
  process.execPath = node; // npm is looked up next to this server's own node first
  try { assert.equal((await (await withNpm()).send(addonFiles({}, reg.lockFor({ "tiny-lib": "1.0.0" })))).json().code, "npm_failed"); }
  finally { process.env.PATH = old.PATH; process.execPath = old.execPath; delete process.env.AUTH_SECRET; delete process.env.MONGO_URL; }
  const env = readFileSync(seen, "utf8");
  assert.doesNotMatch(env, /secret/);
});

test("developer mode keeps a folder's own node_modules", async () => {
  const s = await setup({ developerMode: true, npm: { registry: "http://127.0.0.1:1/", blocked: [], audit: "off" } });
  s.put("acme.parcel", addonFiles({}, { ...reg.lockFor({ "tiny-lib": "1.0.0" }), "node_modules/tiny-lib/index.js": "mine", "node_modules/typescript/index.js": "tool" }));
  assert.equal((await s.api("POST", "/api/addons", { folder: "acme.parcel" })).statusCode, 201);
  assert.equal(readFileSync(join(s.dir, "acme.parcel/node_modules/typescript/index.js"), "utf8"), "tool");
});

// ------------------------------------------------------------------ configuration

test("server settings are checked when it starts", () => {
  const c = addonConfig({ ADDONS_DIR: "/srv/addons", ADDON_DEVELOPER_MODE: "true", ADDON_NPM_REGISTRY: "https://npm.corp/", ADDON_NPM_BLOCK: "a, @b/c@^1.0.0", ADDON_NPM_AUDIT: "block" });
  assert.deepEqual(c, { dir: "/srv/addons", developerMode: true, secrets: { key: undefined, file: join(process.cwd(), "secrets.key") }, npm: { registry: "https://npm.corp/", userconfig: undefined, blocked: [{ name: "a", range: "*" }, { name: "@b/c", range: "^1.0.0" }], audit: "block" } });
  for (const vars of [{ ADDON_DEVELOPER_MODE: "yes" }, { ADDON_NPM_REGISTRY: "npm.corp" }, { ADDON_NPM_BLOCK: "a b" }, { ADDON_NPM_BLOCK: "a@nope" }, { ADDON_NPM_AUDIT: "maybe" }]) assert.throws(() => addonConfig(vars), /ADDON_/, JSON.stringify(vars));
});
