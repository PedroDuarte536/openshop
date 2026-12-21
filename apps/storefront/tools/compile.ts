// Compiles the pages of the shop (Astro). A version is named after everything that goes into it, so one that exists
// never has to be compiled again, and a failed one changes nothing.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { BASE_CSS } from "@openshop/renderer";

const APP = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(import.meta.url);
/** The folder with the packages the pages are compiled with. */
const MODULES = resolve(dirname(require.resolve("astro/package.json")), "..");

const RENDERER = dirname(fileURLToPath(import.meta.resolve("@openshop/renderer")));

/** A checkout step of an addon that brings its own Svelte component. `dir` is the addon's folder, `file` is in it. */
export interface StepComponent { step: string; addon: string; dir: string; file: string }
/** A block of an addon: a Svelte, Astro or JavaScript file. `id` is "addon/block". */
export interface BlockComponent { id: string; addon: string; dir: string; file: string }
/** What the theme in use draws. All files are in `dir`. */
export interface ThemeParts { addon: string; dir: string; layout?: string; styles: string[]; pages: Record<string, string> }
/** Everything of addons that is compiled with the shop. */
export interface Parts { steps: StepComponent[]; blocks: BlockComponent[]; theme: ThemeParts | null }
export const NO_PARTS: Parts = { steps: [], blocks: [], theme: null };

async function filesIn(dir: string): Promise<string[]> {
  return (await readdir(dir, { recursive: true, withFileTypes: true })).filter((f) => f.isFile() && !`${f.parentPath}${sep}`.includes(`${sep}node_modules${sep}`)).map((f) => join(f.parentPath, f.name)).sort();
}
/** The folders of addons that are compiled with the shop: those with the components, and a theme as a whole. */
function foldersOf(p: Parts): { addon: string; dir: string; folder: string }[] {
  const all = [...[...p.steps, ...p.blocks].map((c) => ({ addon: c.addon, dir: c.dir, folder: c.file.split("/")[0] })), ...(p.theme ? [{ addon: p.theme.addon, dir: p.theme.dir, folder: "" }] : [])];
  const whole = new Set(all.filter((f) => !f.folder).map((f) => f.dir));
  return all.filter((f, i) => !(f.folder && whole.has(f.dir)) && all.findIndex((x) => x.dir === f.dir && x.folder === f.folder) === i).sort((a, b) => `${a.addon}/${a.folder}`.localeCompare(`${b.addon}/${b.folder}`));
}
const kindOf = (file: string) => (file.endsWith(".svelte") ? "svelte" : file.endsWith(".astro") ? "astro" : "js");

/** The name of the version these parts and this release of OpenShop give. */
export async function versionOf(parts: Parts): Promise<string> {
  const h = createHash("sha256");
  const add = async (base: string, files: string[]) => { for (const f of files) h.update(f.slice(base.length)).update("\0").update(await readFile(f)).update("\0"); };
  await add(APP, [join(APP, "astro.config.mjs"), fileURLToPath(import.meta.url), ...(await filesIn(join(APP, "src")))]);
  h.update(BASE_CSS);
  await add(RENDERER, await filesIn(RENDERER));
  for (const p of ["astro", "@astrojs/svelte", "svelte", "vite"]) h.update(JSON.parse(await readFile(join(MODULES, p, "package.json"), "utf8")).version);
  h.update(JSON.stringify(parts.steps.map((c) => [c.step, c.file]).sort())).update(JSON.stringify(parts.blocks.map((c) => [c.id, c.file]).sort()));
  if (parts.theme) { const { addon, layout, styles, pages } = parts.theme; h.update(JSON.stringify([addon, layout, styles, Object.entries(pages).sort()])); }
  for (const f of foldersOf(parts)) { h.update(f.addon); await add(f.dir, await filesIn(join(f.dir, f.folder))); const lock = join(f.dir, "package-lock.json"); if (f.folder && existsSync(lock)) await add(f.dir, [lock]); }
  return h.digest("hex").slice(0, 16);
}

export class CompileError extends Error { log: string; constructor(message: string, log: string) { super(message); this.log = log; } }

/**
 * Compiles into `out` (which must not exist). `work` is an empty folder to use. Nothing of an addon runs here: its
 * components are only translated and packed, and the configuration is always ours.
 */
export async function compile(parts: Parts, work: string, out: string, timeoutMs: number, signal?: AbortSignal): Promise<void> {
  await mkdir(work, { recursive: true });
  await cp(join(APP, "src"), join(work, "src"), { recursive: true });
  await cp(join(APP, "astro.config.mjs"), join(work, "astro.config.mjs"));
  await writeFile(join(work, "package.json"), '{"name":"openshop-pages","private":true,"type":"module"}');
  // Marks the top of the project, or the tools look for one in the folders above.
  await writeFile(join(work, "pnpm-workspace.yaml"), "packages: []\n");
  await symlink(MODULES, join(work, "node_modules"), "junction");
  await writeFile(join(work, "src/styles/base.css"), BASE_CSS);
  const theirs = foldersOf(parts);
  for (const f of theirs) {
    const from = join(f.dir, f.folder), to = join(work, "src/addons", f.addon), modules = join(f.dir, "node_modules");
    await cp(from, join(to, f.folder), { recursive: true, filter: (src) => src === from || !/^(\..*|node_modules)$/.test(src.split(sep).pop()!) });
    if (existsSync(modules) && !existsSync(join(to, "node_modules"))) await symlink(modules, join(to, "node_modules"), "junction");
  }
  await writeAddons(join(work, "src/addons"), parts);
  const folders = [work, MODULES, dirname(RENDERER), ...new Set(theirs.map((f) => join(f.dir, "node_modules")).filter(existsSync))];
  await astro(work, folders, theirs.length > 0, timeoutMs, signal);
  await rename(join(work, "dist"), out);
}

/** The files that say what there is of addons (src/addons). Those without anything stay as they are in the sources. */
async function writeAddons(dir: string, { steps, blocks, theme }: Parts) {
  const write = (name: string, text: string) => writeFile(join(dir, name), text), path = (addon: string, file: string) => JSON.stringify(`./${addon}/${file}`);
  if (steps.length) await write("steps.ts", `export const stepComponents = {\n${steps.map((c) => `  ${JSON.stringify(c.step)}: () => import(${path(c.addon, c.file)}),`).join("\n")}\n};\n`);
  if (blocks.length) {
    const drawn = blocks.filter((b) => kindOf(b.file) !== "js"), live = blocks.filter((b) => kindOf(b.file) !== "astro");
    await write("blocks.ts", `${drawn.map((b, i) => `import B${i} from ${path(b.addon, b.file)};`).join("\n")}\nexport const blocks = {\n${blocks.map((b) => `  ${JSON.stringify(b.id)}: { kind: "${kindOf(b.file)}"${kindOf(b.file) === "js" ? "" : `, component: B${drawn.indexOf(b)}`} },`).join("\n")}\n};\n`);
    if (live.length) await write("blocks-browser.ts", `export const blocks = {\n${live.map((b) => `  ${JSON.stringify(b.id)}: { kind: "${kindOf(b.file)}", load: () => import(${path(b.addon, b.file)}) },`).join("\n")}\n};\n`);
  }
  if (theme) {
    const pages = Object.entries(theme.pages);
    await write("theme.ts", `${theme.layout ? `import Layout from ${path(theme.addon, theme.layout)};\n` : ""}${pages.map(([, f], i) => `import P${i} from ${path(theme.addon, f)};`).join("\n")}\nexport const layout = ${theme.layout ? "Layout" : "null"};\nexport const styled = ${theme.styles.length > 0};\nexport const pages = { ${pages.map(([k], i) => `${k}: P${i}`).join(", ")} };\n`);
    if (theme.styles.length) await write("theme.css", theme.styles.map((f) => `@import ${path(theme.addon, f)};\n`).join(""));
  }
}

function astro(cwd: string, folders: string[], limited: boolean, timeoutMs: number, signal?: AbortSignal): Promise<void> {
  return new Promise((ok, no) => {
    // Without the server's environment: the database's address and the keys are none of its business.
    // With components of addons, the compiler can only read what they are made of (and what Vite looks at to find out
    // which system it is on). Without them there is nothing in it that isn't ours.
    const system = ["/proc/sys/fs/binfmt_misc/WSLInterop", "/run/WSL", "/run/.containerenv", "/.dockerenv", "/proc/self/cgroup", "/proc/version"];
    const limits = limited ? ["--permission", "--allow-addons", "--allow-worker", "--allow-child-process", "--disable-warning=SecurityWarning", `--allow-fs-write=${realpathSync(cwd)}/`, ...[...new Set([...folders, ...folders.map((f) => realpathSync(f))])].map((f) => `--allow-fs-read=${f}/`), ...system.map((f) => `--allow-fs-read=${f}`)] : [];
    const child = spawn(process.execPath, [...limits, join(MODULES, "astro/bin/astro.mjs"), "build"], { cwd, env: { OPENSHOP_FOLDERS: JSON.stringify(folders), PATH: process.env.PATH, HOME: cwd, TMPDIR: process.env.TMPDIR, NODE_ENV: "production", ASTRO_TELEMETRY_DISABLED: "1", NO_COLOR: "1" }, stdio: ["ignore", "pipe", "pipe"], signal, killSignal: "SIGKILL" });
    let log = "", late = false;
    const add = (d: Buffer) => { log = (log + d.toString()).slice(-20_000); };
    child.stdout.on("data", add); child.stderr.on("data", add);
    const timer = setTimeout(() => { late = true; child.kill("SIGKILL"); }, timeoutMs);
    child.on("error", (e) => { clearTimeout(timer); no(new CompileError(e.message, log)); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) return ok();
      // Astro's last words are where the mistake is, with the paths of the temporary folder.
      const text = log.replaceAll(`${cwd}/`, "").trim();
      return no(new CompileError(late ? `It took longer than ${Math.round(timeoutMs / 1000)} seconds.` : firstError(text), text));
    });
  });
}
/** The line that says what is wrong, without what Astro and Vite write around it. */
function firstError(log: string): string {
  const lines = log.split("\n").map((l) => l.replace(/^\d\d:\d\d:\d\d /, "").replace(/^\[ERROR\] (\[\w+\] )?/, "").replace(/✗ Build failed in [\d.]+m?s/, "").trim());
  const from = log.split("\n").findIndex((l) => /error|failed/i.test(l)), until = lines.findIndex((l, i) => i > from && /^(Stack trace|Location|Hint|Error reference):/.test(l));
  const said = lines.slice(Math.max(from, 0), until < 0 ? from + 4 : until).filter((l) => l && !/^https:\/\/svelte\.dev/.test(l)).join(" ").replaceAll("src/addons/", "").replace(/^\[\w+\] /, "").replace(/ ╭.*/s, "").replace(/\s+/g, " ").trim();
  // Astro says where on a line of its own.
  const where = /Location:\s+(?:src\/addons\/)?(\S+:\d+:\d+)/.exec(log)?.[1], file = where?.replace(/:\d+:\d+$/, "");
  return (where && !said.includes(`${file}:`) ? `${where} ${said}` : said).slice(0, 500) || "Astro stopped without saying why.";
}
