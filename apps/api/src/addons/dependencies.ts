// An addon's npm dependencies. They aren't in its zip: OpenShop downloads exactly what the addon's package-lock.json
// pins, from the registry this server allows. npm checks downloads against the lockfile; this file checks the lockfile.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { delimiter, dirname, join } from "node:path";
import semver from "semver";
import type { Risk } from "@openshop/addons";
import { CONFIG, ConfigError } from "../config.ts";
import { AddonError, type Dependency } from "./types.ts";

export interface NpmConfig {
  /** Only download from here (a private registry or mirror). Unset: npm's own setting, normally registry.npmjs.org. */
  registry?: string;
  /** An .npmrc for the registry's credentials and certificates. */
  userconfig?: string;
  /** Packages no addon may use, as name or name@range. */
  blocked: { name: string; range: string }[];
  /** Known security problems: warn (the owner has to accept them), block (serious ones can't be installed) or off. */
  audit: "warn" | "block" | "off";
}

/** ADDON_NPM_BLOCK: "event-stream, axios@<1.8.0, @scope/thing@2.x". */
export function parseBlocked(v: string | undefined): NpmConfig["blocked"] {
  return (v ?? "").split(",").map((s) => s.trim()).filter(Boolean).map((s) => {
    const at = s.lastIndexOf("@"), name = at > 0 ? s.slice(0, at) : s, range = at > 0 ? s.slice(at + 1) : "*";
    if (!NAME.test(name) || semver.validRange(range) === null) throw new ConfigError(`ADDON_NPM_BLOCK: "${s}" must be a package name, optionally with a version range (axios@<1.8.0)`);
    return { name, range };
  });
}

const NAME = /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/i;
const bad = (message: string, path = "package-lock.json") => new AddonError("This addon's dependencies can't be installed safely.", "bad_dependencies", 400, [{ path, message }]);

interface LockEntry { version?: string; resolved?: string; integrity?: string; name?: string; dev?: boolean; link?: boolean; inBundle?: boolean }
type Lock = { lockfileVersion?: number; packages?: Record<string, LockEntry> };

/**
 * What the lockfile will really install. Refuses what npm would accept: entries without a checksum, packages from
 * outside a registry, and a different package hiding behind a well-known name (which would also get around the block list).
 */
function lockedPackages(lock: Lock, blocked: NpmConfig["blocked"]): Dependency[] {
  if (!lock || typeof lock !== "object" || !lock.packages || typeof lock.packages !== "object" || !((lock.lockfileVersion ?? 0) >= 2)) throw bad("must be written by npm 7 or newer (run npm install again)");
  const out = new Map<string, Dependency>();
  for (const [key, e] of Object.entries(lock.packages)) {
    if (key === "" || e.dev) continue;
    const installedAs = key.slice(key.lastIndexOf("node_modules/") + "node_modules/".length);
    const name = e.name ?? installedAs;
    if (!key.startsWith("node_modules/") || e.link || !NAME.test(name) || !semver.valid(e.version ?? "")) throw bad(`${key}: only packages from an npm registry are allowed`);
    // Bundled packages come inside another package's download, which has its own checksum.
    if (!e.inBundle) {
      const path = /^https?:\/\//.test(e.resolved ?? "") ? decodeURIComponent(new URL(e.resolved!).pathname) : "";
      const m = /\/((?:@[^/]+\/)?[^/]+)\/-\/([^/]+)\.tgz$/.exec(path);
      if (!m) throw bad(`${name}: only packages from an npm registry are allowed`);
      if (m[1] !== name || m[2] !== `${name.split("/").pop()}-${e.version}`) throw bad(`${name}@${e.version}: the download is a different package (${m[1]}, ${m[2]})`);
      if (!/^sha(512|384|256)-/.test(e.integrity ?? "")) throw bad(`${name}: the checksum (integrity) is missing`);
    }
    const rule = blocked.find((b) => b.name === name && semver.satisfies(e.version!, b.range, { includePrerelease: true }));
    if (rule) throw new AddonError(`This server doesn't allow addons that use ${name}${rule.range === "*" ? "" : ` ${rule.range}`}.`, "blocked_dependency", 403, [{ path: "package-lock.json", message: `${name}@${e.version} is blocked on this server` }]);
    out.set(`${name}@${e.version}`, { name, version: e.version! });
  }
  if (out.size > CONFIG.addons.maxDependencies) throw bad(`${out.size} packages are too many (at most ${CONFIG.addons.maxDependencies})`);
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name) || semver.compare(a.version, b.version));
}

export interface DependencyPlan { packages: Dependency[]; packageJson: string; lock: string }
const KEEP = ["name", "version", "dependencies", "devDependencies", "optionalDependencies", "peerDependencies", "peerDependenciesMeta", "overrides"];

async function readJson(file: string, max: number): Promise<{ text: string; value: Record<string, unknown> } | null> {
  const s = await lstat(file).catch(() => null);
  if (!s) return null;
  const name = file.split(/[\\/]/).pop()!;
  if (!s.isFile() || s.size > max) throw bad("is too big", name);
  const text = await readFile(file, "utf8");
  try { const value = JSON.parse(text); if (value && typeof value === "object" && !Array.isArray(value)) return { text, value }; } catch { /* below */ }
  throw bad("isn't valid JSON", name);
}

/** Null when the addon has no dependencies. */
export async function planDependencies(dir: string, cfg: NpmConfig): Promise<DependencyPlan | null> {
  const pkg = await readJson(join(dir, "package.json"), CONFIG.addons.maxManifestBytes);
  const wants = Object.keys({ ...(pkg?.value.dependencies as object), ...(pkg?.value.optionalDependencies as object) });
  if (!pkg || !wants.length) return null;
  const lock = await readJson(join(dir, "package-lock.json"), CONFIG.addons.maxLockfileBytes);
  if (!lock) throw bad("is missing. It says exactly which versions to download: run npm install and add the file to the addon");
  const packages = lockedPackages(lock.value as Lock, cfg.blocked);
  return { packages, packageJson: JSON.stringify(Object.fromEntries(KEEP.filter((k) => k in pkg.value).map((k) => [k, pkg.value[k]]))), lock: lock.text };
}

// ------------------------------------------------------------------ npm

/**
 * Runs npm in a folder of its own that holds nothing but the two package files, so settings inside an addon (.npmrc)
 * don't count. It gets none of this server's environment: no secrets, only what it needs to reach the registry.
 */
async function npm(cfg: NpmConfig, cwd: string, args: string[], timeoutMs: number): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const home = join(cwd, ".npm-home");
  await mkdir(home, { recursive: true });
  await writeFile(join(home, "globalrc"), "");
  await writeFile(join(home, "userrc"), "");
  const pass = ["HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy", "NODE_EXTRA_CA_CERTS", "SystemRoot"];
  const env: Record<string, string> = { PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ""}`, HOME: home };
  for (const k of pass) if (process.env[k]) env[k] = process.env[k]!;
  const all = [...args, `--cache=${join(home, "cache")}`, `--userconfig=${cfg.userconfig ?? join(home, "userrc")}`, `--globalconfig=${join(home, "globalrc")}`, "--replace-registry-host=always", "--omit=dev", "--ignore-scripts", "--no-fund", "--no-update-notifier",
    // One quick retry: npm's own default keeps someone waiting for over a minute when the registry is down.
    "--fetch-retries=1", "--fetch-retry-mintimeout=500", "--fetch-retry-maxtimeout=2000", "--fetch-timeout=60000", ...(cfg.registry ? [`--registry=${cfg.registry}`] : [])];
  return new Promise((ok, no) => {
    const p = spawn("npm", all, { cwd, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
    let stdout = "", stderr = "";
    p.stdout.on("data", (d) => { if (stdout.length < 20e6) stdout += d; });
    p.stderr.on("data", (d) => { if (stderr.length < 1e6) stderr += d; });
    const t = setTimeout(() => { try { process.kill(-p.pid!, "SIGKILL"); } catch { /* already gone */ } }, timeoutMs);
    p.on("error", (e) => { clearTimeout(t); no((e as NodeJS.ErrnoException).code === "ENOENT" ? new AddonError("npm isn't installed on this server, so addons with dependencies can't be installed.", "no_npm", 503) : e); });
    p.on("close", (code) => { clearTimeout(t); ok({ code, stdout, stderr }); });
  });
}

async function prepare(dir: string, plan: DependencyPlan) {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "package.json"), plan.packageJson);
  await writeFile(join(dir, "package-lock.json"), plan.lock);
}

/** Downloads the dependencies into `workDir`/node_modules. Their install scripts never run. */
export async function installDependencies(plan: DependencyPlan, cfg: NpmConfig, workDir: string): Promise<void> {
  await prepare(workDir, plan);
  const r = await npm(cfg, workDir, ["ci", "--no-audit", "--no-bin-links", "--install-strategy=hoisted"], CONFIG.addons.npmInstallMs);
  if (r.code !== 0) {
    const lines = r.stderr.split("\n").map((l) => l.replace(/^npm (error|ERR!) ?/i, "").trim()).filter((l) => l && !/^npm warn|complete log|^A complete/i.test(l));
    throw new AddonError("The addon's dependencies couldn't be downloaded. Nothing was installed.", "npm_failed", 502, [{ path: "npm", message: (r.code === null ? "npm took too long" : lines.slice(0, 6).join(" ") || `npm stopped with code ${r.code}`).slice(0, 600) }]);
  }
  // npm reports what it really installed. It must be what was reviewed: a lockfile can also mislead about what is "dev".
  const done = JSON.parse(await readFile(join(workDir, "node_modules", ".package-lock.json"), "utf8")) as Lock;
  const reviewed = new Set(plan.packages.map((p) => `${p.name}@${p.version}`));
  const extra = lockedPackages({ ...done, packages: Object.fromEntries(Object.entries(done.packages ?? {}).map(([k, e]) => [k, { ...e, dev: false }])) }, cfg.blocked).find((p) => !reviewed.has(`${p.name}@${p.version}`));
  if (extra) throw bad(`${extra.name}@${extra.version} would be installed but isn't declared as a dependency`);
}

interface Advisory { id: string; name: string; title: string; severity: string }
const SERIOUS = ["high", "critical"];

/** Asks the registry about known security problems in the locked versions. */
export async function auditDependencies(plan: DependencyPlan, cfg: NpmConfig, workDir: string): Promise<{ risk: Risk | null; note: string | null }> {
  if (cfg.audit === "off") return { risk: null, note: null };
  await prepare(workDir, plan);
  const r = await npm(cfg, workDir, ["audit", "--json", "--package-lock-only"], CONFIG.addons.npmAuditMs);
  let found: Advisory[] | null = null;
  try {
    const v = JSON.parse(r.stdout) as { vulnerabilities?: Record<string, { via: (string | { url?: string; source?: number; title?: string; severity?: string; name?: string })[] }> };
    if (v.vulnerabilities) {
      const byId = new Map<string, Advisory>();
      for (const [name, x] of Object.entries(v.vulnerabilities)) for (const a of x.via) if (typeof a === "object") {
        const id = String(a.url ?? a.source).split("/").pop()!;
        byId.set(id, { id, name: a.name ?? name, title: a.title ?? "", severity: a.severity ?? "unknown" });
      }
      found = [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
    }
  } catch { /* not an answer: below */ }
  if (!found) {
    if (cfg.audit === "block") throw new AddonError("This server only installs addons whose dependencies were checked for known security problems, and the check isn't available right now.", "audit_unavailable", 503);
    return { risk: null, note: "The dependencies couldn't be checked for known security problems: this registry doesn't offer the check, or it can't be reached." };
  }
  if (!found.length) return { risk: null, note: null };
  const serious = found.filter((a) => SERIOUS.includes(a.severity));
  const list = [...serious, ...found.filter((a) => !serious.includes(a))].slice(0, 5).map((a) => `${a.name}: ${a.title} (${a.severity})`).join("; ") + (found.length > 5 ? `; and ${found.length - 5} more` : "");
  if (cfg.audit === "block" && serious.length) throw new AddonError("This server doesn't install addons whose dependencies have serious known security problems.", "vulnerable_dependency", 403, serious.map((a) => ({ path: a.name, message: `${a.title} (${a.severity})` })));
  // The id names the exact problems: when new ones become known, an upgrade asks again.
  const id = createHash("sha256").update(found.map((a) => a.id).join()).digest("hex").slice(0, 12);
  return { risk: { id: `dependencies:${id}`, label: `Use dependencies with ${found.length} known security ${found.length === 1 ? "problem" : "problems"}`, risk: `${list}.` }, note: null };
}
