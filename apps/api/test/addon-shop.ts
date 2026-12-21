import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { addonFiles, b64, zip, type Files } from "./addon-helpers.ts";
import { make } from "./catalogue-helpers.ts";

const apps: { close(): Promise<unknown> }[] = [];
after(() => Promise.all(apps.map((a) => a.close())));

/** A shop that addons can be installed in, each from its code. */
export async function addonShop(site: object = {}) {
  const m = await make({ addons: { dir: join(mkdtempSync(join(tmpdir(), "addons-")), "addons"), npm: { blocked: [], audit: "off" }, secrets: { key: "a-test-key-that-is-long-enough", file: "unused" } }, ...site });
  apps.push(m.app);
  const install = async (code: string, man: Record<string, unknown> = {}, files: Files = {}) => {
    const z = b64(zip(addonFiles(man, { "index.js": code, ...files })));
    const accept = ((await m.api("POST", "/api/addons/review", { zip: z })).json().risks ?? []).map((r: { id: string }) => r.id);
    const r = await m.api("POST", "/api/addons", { zip: z, accept });
    assert.ok(r.statusCode < 300, r.body);
    return r.json();
  };
  const log = async (id = "acme.parcel") => (await m.api("GET", `/api/addons/${id}/log`)).json().items.map((l: { message: string }) => l.message) as string[];
  return { ...m, install, log };
}

