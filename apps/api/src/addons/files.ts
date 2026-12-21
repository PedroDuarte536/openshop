// Reading addon packages: unpacking zips safely, and describing a folder's exact contents.
import { createHash } from "node:crypto";
import { createReadStream, type Stats } from "node:fs";
import { link, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Readable } from "node:stream";
import yauzl, { type Entry, type ZipFile } from "yauzl";
import { MANIFEST_FILE, manifestFiles, parseFields, parseManifest, type AddonManifest, type Field } from "@openshop/addons";
import { CONFIG } from "../config.ts";
import { AddonError } from "./types.ts";

const LIMITS = CONFIG.addons;
const MB = 1024 * 1024;
const bad = (message: string) => new AddonError(message, "bad_package");
const tooBig = () => bad(`The addon is too big: at most ${LIMITS.maxFiles} files and ${LIMITS.maxUnpackedBytes / MB} MB once unpacked.`);
const NODE_MODULES = "Leave node_modules out of the addon: OpenShop downloads its dependencies from package.json and package-lock.json.";
/** Files operating systems add by themselves. */
const isJunk = (p: string) => /(^|\/)(__MACOSX|\.DS_Store|Thumbs\.db|desktop\.ini)(\/|$)/.test(p);

// ------------------------------------------------------------------ zip

const openZip = (zip: Buffer) => new Promise<ZipFile>((ok, no) => yauzl.fromBuffer(zip, { lazyEntries: true, validateEntrySizes: true, strictFileNames: true }, (e, z) => (e ? no(bad("This isn't a zip file, or it is damaged.")) : ok(z))));

async function zipEntries(z: ZipFile): Promise<Entry[]> {
  const entries: Entry[] = [];
  let total = 0;
  await new Promise<void>((ok, no) => {
    // The library refuses absolute paths, "..", backslashes and damaged directories by itself.
    z.on("error", (e: Error) => no(bad(`The zip can't be read safely: ${e.message}`)));
    z.on("end", () => ok());
    z.on("entry", (e: Entry) => {
      total += e.uncompressedSize;
      if (entries.length >= LIMITS.maxFiles * 2 || total > LIMITS.maxUnpackedBytes) return no(tooBig());
      if (((e.externalFileAttributes >>> 16) & 0o170000) === 0o120000) return no(bad(`The zip contains a link (${e.fileName}). Only ordinary files are allowed.`));
      if (e.isEncrypted()) return no(bad("The zip is protected with a password."));
      entries.push(e);
      z.readEntry();
    });
    z.readEntry();
  });
  const files = entries.filter((e) => !e.fileName.endsWith("/") && !isJunk(e.fileName));
  if (files.length > LIMITS.maxFiles) throw tooBig();
  return files;
}

/** Unpacks an addon zip into `dest` (a new folder). The manifest is at the top of the zip, or inside one single folder. */
export async function unpackZip(zip: Buffer, dest: string): Promise<void> {
  const z = await openZip(zip);
  try {
    const entries = await zipEntries(z);
    let prefix = "";
    if (!entries.some((e) => e.fileName === MANIFEST_FILE)) {
      const top = entries[0]?.fileName.split("/")[0];
      if (!top || !entries.some((e) => e.fileName === `${top}/${MANIFEST_FILE}`) || !entries.every((e) => e.fileName.startsWith(`${top}/`))) throw bad(`This zip has no ${MANIFEST_FILE}, so it isn't an OpenShop addon.`);
      prefix = `${top}/`;
    }
    const names = new Set<string>();
    for (const e of entries) {
      const name = e.fileName.slice(prefix.length);
      checkName(name);
      // "A.js" and "a.js" are one file on some disks: which one wins must not depend on the server.
      const key = name.normalize("NFC").toLowerCase();
      if (names.has(key)) throw bad(`The zip contains ${name} twice.`);
      names.add(key);
    }
    let total = 0;
    const made = new Set<string>();
    for (const e of entries) {
      const to = join(dest, e.fileName.slice(prefix.length)), dir = dirname(to);
      if (!made.has(dir)) { await mkdir(dir, { recursive: true }); made.add(dir); }
      const from = await new Promise<Readable>((ok, no) => z.openReadStream(e, (err, s) => (err ? no(err) : ok(s))));
      const chunks: Buffer[] = [];
      // Counted while unpacking too: the sizes a zip declares are only a claim.
      for await (const c of from) { if ((total += (c as Buffer).length) > LIMITS.maxUnpackedBytes) throw tooBig(); chunks.push(c as Buffer); }
      await writeFile(to, Buffer.concat(chunks), { flag: "wx", mode: 0o644 });
    }
  } catch (e) {
    throw e instanceof AddonError ? e : bad(`The zip can't be unpacked: ${(e as Error).message}`);
  } finally { z.close(); }
}

function checkName(name: string) {
  if (name.split("/").includes("node_modules")) throw bad(NODE_MODULES);
  if (name.length > LIMITS.maxPathLength || /[\0-\x1f\\:*?"<>|]/.test(name)) throw bad(`A file name in the addon isn't allowed: ${JSON.stringify(name.slice(0, 80))}`);
}

// ------------------------------------------------------------------ folders

interface FileInfo { path: string; size: number; sha256: string }
export interface Contents { fingerprint: string; files: number; bytes: number }

// Hashing every file each time someone opens the Addons screen would be wasteful: a file whose size, times and inode
// are the same as last time has the same contents.
const hashes = new Map<string, { key: string; sha256: string }>();
const MAX_CACHED = 50_000;
const statKey = (s: Stats) => `${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`;
async function sha256(file: string, s: Stats): Promise<string> {
  const key = statKey(s), hit = hashes.get(file);
  if (hit?.key === key) return hit.sha256;
  const h = createHash("sha256");
  for await (const c of createReadStream(file)) h.update(c as Buffer);
  const v = h.digest("hex");
  if (hashes.size >= MAX_CACHED) hashes.clear();
  hashes.set(file, { key, sha256: v });
  return v;
}

async function walk(root: string, opts: { skip: (name: string, depth: number) => boolean; max: number }): Promise<FileInfo[]> {
  const out: FileInfo[] = [];
  const visit = async (dir: string, rel: string, depth: number) => {
    for (const e of (await readdir(dir, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (isJunk(e.name) || opts.skip(e.name, depth)) continue;
      const path = rel ? `${rel}/${e.name}` : e.name, full = join(dir, e.name);
      if (e.isDirectory()) { await visit(full, path, depth + 1); continue; }
      if (!e.isFile()) throw bad(`${path} is a link or a special file. Only ordinary files are allowed.`);
      if (out.length >= opts.max) throw tooBig();
      const s = await lstat(full);
      out.push({ path, size: s.size, sha256: await sha256(full, s) });
    }
  };
  await visit(root, "", 0);
  return out;
}
function summary(files: FileInfo[]): Contents {
  const h = createHash("sha256");
  for (const f of [...files].sort((a, b) => (a.path < b.path ? -1 : 1))) h.update(`${f.path}\0${f.size}\0${f.sha256}\n`);
  return { fingerprint: h.digest("hex"), files: files.length, bytes: files.reduce((a, f) => a + f.size, 0) };
}

/** The addon's own files (its node_modules are described separately). In developer mode a git checkout is fine. */
export async function contentsOf(dir: string, developerMode: boolean): Promise<Contents> {
  const files = await walk(dir, {
    max: LIMITS.maxFiles,
    skip: (name, depth) => {
      if (name === "node_modules" && depth === 0) return true;
      if (name === ".git") { if (developerMode) return true; throw bad("The addon's folder contains .git. Remove it, or run the server in developer mode."); }
      return false;
    },
  });
  for (const f of files) checkName(f.path);
  const c = summary(files);
  if (c.bytes > LIMITS.maxUnpackedBytes) throw tooBig();
  return c;
}

/** Everything npm installed for an addon, or null when it has no dependencies. */
export async function dependencyContents(addonDir: string): Promise<string | null> {
  const dir = join(addonDir, "node_modules");
  if (!(await lstat(dir).catch(() => null))) return null;
  return summary(await walk(dir, { skip: () => false, max: 200_000 })).fingerprint;
}

/** The manifest in a folder, checked: also that every file it names exists. */
export async function readManifest(dir: string): Promise<AddonManifest> {
  const file = join(dir, MANIFEST_FILE);
  const s = await lstat(file).catch(() => null);
  if (!s?.isFile()) throw bad(`There is no ${MANIFEST_FILE} here, so it isn't an OpenShop addon.`);
  if (s.size > LIMITS.maxManifestBytes) throw bad(`${MANIFEST_FILE} is too big.`);
  const r = parseManifest(await readFile(file, "utf8"));
  const invalid = (issues: typeof r.issues | { path: string; message: string }[]) => new AddonError("This addon has mistakes its developer needs to fix.", "invalid_manifest", 400, issues);
  if (!r.manifest) throw invalid(r.issues);
  const missing = [];
  for (const f of manifestFiles(r.manifest)) if (!(await lstat(join(dir, f.message)).catch(() => null))?.isFile()) missing.push({ path: f.path, message: `the addon has no file "${f.message}"` });
  if (missing.length) throw invalid(missing);
  return r.manifest;
}

/** The addon's settings as fields. */
export async function readSettings(dir: string, m: AddonManifest): Promise<Field[]> {
  if (!m.settings) return [];
  const invalid = (issues: { path: string; message: string }[]) => new AddonError("This addon has mistakes its developer needs to fix.", "invalid_manifest", 400, issues);
  let schema: unknown;
  try { schema = JSON.parse((await readFile(join(dir, m.settings), "utf8")).replace(/^\uFEFF/, "")); } catch (e) { throw invalid([{ path: "settings", message: `${m.settings} isn't valid JSON: ${(e as Error).message}` }]); }
  const r = parseFields(schema, m.settings, { secrets: true, tables: true });
  if (r.issues.length) throw invalid(r.issues);
  return r.fields;
}

// ------------------------------------------------------------------ sharing dependencies

const STORE = ".store";
/**
 * Addons often use the same packages. Each keeps its own node_modules, but identical files are stored once: every copy
 * is a hard link to one file in the store. On disks without hard links this does nothing.
 */
export async function shareFiles(addonsDir: string, nodeModules: string): Promise<void> {
  const store = join(addonsDir, STORE);
  await mkdir(store, { recursive: true });
  for (const f of await walk(nodeModules, { skip: () => false, max: 200_000 })) {
    if (!f.size) continue;
    const file = join(nodeModules, f.path), shared = join(store, f.sha256);
    try {
      // Never trust the store blindly: a file someone changed there must not spread to another addon.
      const s = await lstat(shared).catch(() => null);
      if (s && (await sha256(shared, s)) !== f.sha256) await rm(shared);
      if (s && (await lstat(shared).catch(() => null))) { await link(shared, `${file}.os-link`); await rename(`${file}.os-link`, file); }
      else await link(file, shared);
    } catch (e) {
      if (["EPERM", "ENOTSUP", "EXDEV", "EMLINK", "EOPNOTSUPP", "ENOSYS"].includes((e as NodeJS.ErrnoException).code ?? "")) return;
      throw e;
    }
  }
}
/** Forgets stored files no addon uses any more. */
export async function pruneStore(addonsDir: string): Promise<void> {
  const store = join(addonsDir, STORE);
  for (const name of await readdir(store).catch(() => [] as string[])) {
    const s = await lstat(join(store, name)).catch(() => null);
    if (s && s.nlink <= 1) await rm(join(store, name), { force: true });
  }
}
