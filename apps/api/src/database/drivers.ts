// The databases OpenShop can use. Each is an addon of type "database": three come with OpenShop, others can be installed.
// They run inside OpenShop itself, because everything else needs them.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkValues, parseFields, withDefaults, type AddonManifest, type Field } from "@openshop/addons";
import { BatchError, DuplicateKeyError, type DatabaseDriver, type DataStore } from "@openshop/db";
import { contentsOf, dependencyContents, readManifest, readSettings } from "../addons/files.ts";
import { AddonError, type AddonConfig } from "../addons/types.ts";
import { CONFIG } from "../config.ts";

export interface Driver { id: string; manifest: AddonManifest; fields: Field[]; included: boolean; files: { fingerprint: string; dependencies: string | null } | null }
export interface Opened { store: DataStore; about: string }

const INCLUDED: Record<string, { package: string; load: () => Promise<unknown> }> = {
  "openshop.sqlite": { package: "@openshop/db-sqlite", load: () => import("@openshop/db-sqlite") },
  "openshop.postgres": { package: "@openshop/db-postgres", load: () => import("@openshop/db-postgres") },
  "openshop.mongo": { package: "@openshop/db-mongo", load: () => import("@openshop/db-mongo") },
};
export const isIncluded = (id: string) => Object.hasOwn(INCLUDED, id);

function included(id: string): Driver {
  const dir = dirname(fileURLToPath(import.meta.resolve(INCLUDED[id].package))), json = (f: string) => JSON.parse(readFileSync(join(dir, f), "utf8"));
  const manifest = json("openshop.addon.json") as AddonManifest;
  return { id, manifest, fields: parseFields(json(manifest.settings!), manifest.settings!, { secrets: true }).fields, included: true, files: null };
}

/** A promise that gives up. What it was waiting for may still go on. */
export async function within<T>(ms: number, what: string, p: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try { return await Promise.race([p, new Promise<never>((_ok, no) => { timer = setTimeout(() => no(new Error(`${what} took longer than ${Math.round(ms / 1000)} seconds`)), ms); })]); }
  finally { clearTimeout(timer); }
}

export function createDrivers(cfg: Pick<AddonConfig, "dir" | "developerMode">, dataDir: string) {
  const folder = (id: string) => join(cfg.dir, id);
  async function read(dir: string): Promise<Driver | null> {
    const manifest = await readManifest(dir);
    if (manifest.type !== "database") return null;
    return { id: manifest.id, manifest, fields: await readSettings(dir, manifest), included: false, files: { fingerprint: (await contentsOf(dir, cfg.developerMode)).fingerprint, dependencies: await dependencyContents(dir) } };
  }
  /** Null: there is no such database addon. */
  async function get(id: string): Promise<Driver | null> {
    if (isIncluded(id)) return included(id);
    try { return await read(folder(id)); }
    catch (e) { if (e instanceof AddonError || (e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; }
  }
  /** `files`: what was installed. Code that isn't exactly that never runs (except in developer mode). */
  async function open(d: Driver, settings: Record<string, unknown>, files: Driver["files"]): Promise<Opened> {
    if (!d.included && !cfg.developerMode && (d.files?.fingerprint !== files?.fingerprint || d.files?.dependencies !== files?.dependencies)) throw new Error(`the files of ${d.manifest.name} were changed since it was installed. Install it again`);
    return run(d, d.included ? INCLUDED[d.id].load() : code(folder(d.id), d), settings);
  }
  /** With its files somewhere else than where they will be. */
  async function openFrom(dir: string, settings: Record<string, unknown>): Promise<Opened> { const d = (await read(dir))!; return run(d, code(dir, d), settings); }
  const code = (dir: string, d: Driver): Promise<unknown> => import(`${pathToFileURL(join(dir, d.manifest.main!)).href}?${d.files!.fingerprint}`);
  async function run(d: Driver, load: Promise<unknown>, settings: Record<string, unknown>): Promise<Opened> {
    const driver = ((await load) as { default?: DatabaseDriver }).default;
    if (typeof driver?.open !== "function") throw new Error(`${d.manifest.main} doesn't export a function called open (export default { open })`);
    const opening = driver.open({ settings: withDefaults(d.fields, settings), dir: dataDir, DuplicateKeyError, BatchError });
    try { return await within(CONFIG.database.openMs, "Opening the database", opening); }
    catch (e) { void Promise.resolve(opening).then((o) => o.store.close(), () => undefined); throw e; }
  }
  return { included: () => Object.keys(INCLUDED).map(included), get, open, openFrom, check: (d: Driver, raw: unknown) => checkValues(d.fields, raw) };
}
export type Drivers = ReturnType<typeof createDrivers>;
