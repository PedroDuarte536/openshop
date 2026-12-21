// The shop's pages as files. Whenever something changes, every page is worked out again and those that look different
// are drawn and replaced, one file at a time: visitors and CDNs only ever get finished files. When the pages themselves
// change (a release of OpenShop, an addon with its own checkout step), they are compiled next to the current ones,
// which stay until everything is ready, also when that never happens.
import { randomUUID } from "node:crypto";
import { cp, mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setImmediate as breathe } from "node:timers/promises";
import { DuplicateKeyError } from "@openshop/db";
import { compile, CompileError, versionOf, type Parts } from "@openshop/storefront/compile";
import { createDrawer, type Drawer } from "@openshop/storefront/drawer";
import type { PageData } from "@openshop/storefront/data";
import { catalogueVersion, onCatalogueChange } from "../catalogue/meta.ts";
import { searchFor } from "../catalogue/search/service.ts";
import { CONFIG } from "../config.ts";
import { forgetSettings } from "../settings.ts";
import type { Db } from "../types.ts";
import type { ThemeSource } from "./addons.ts";
import { addresses, fingerprint, pageAt, siteNow } from "./data.ts";

const C = CONFIG.site;
export interface SiteConfig {
  /** Where the compiled pages and the finished files are. Everything in it can be made again. */
  dir: string;
  /** false: nothing is made in advance; each page is drawn when someone asks for it (tests, development). */
  publish: boolean;
}
export interface SiteStatus {
  state: "published" | "publishing" | "failed" | "off";
  /** While publishing: pages looked at so far. */
  done: number; total: number;
  publishedAt: string | null; pages: number;
  /** Why the newest pages couldn't be compiled: visitors get the earlier ones, with the newest content. */
  error: { message: string; log: string | null; at: string } | null;
  /** Single pages that couldn't be drawn. They stay as they were. */
  problems: { address: string; message: string }[];
}
/** In a compiled version that is being previewed. */
const LOOKED = "looked-at";
const exists = async (p: string) => !!(await stat(p).catch(() => null));
const fileOf = (address: string) => `${address === "/" ? "/index" : address}.html`;
async function replace(file: string, content: string) { await mkdir(dirname(file), { recursive: true }); const tmp = `${file}.${randomUUID()}`; await writeFile(tmp, content); await rename(tmp, file); }

/** `partsNow`: what addons bring to the pages, with the theme in use or with another one. */
export function createSite(db: Db, cfg: SiteConfig, partsNow: (theme?: ThemeSource | null) => Promise<Parts>) {
  const at = (...p: string[]) => join(cfg.dir, ...p);
  const status: SiteStatus = { state: cfg.publish ? "publishing" : "off", done: 0, total: 0, publishedAt: null, pages: 0, error: null, problems: [] };
  let closed = false;
  const stopping = new AbortController();

  // ---------------------------------------------------------------- one process at a time writes here
  async function locked<T>(fn: () => Promise<T>): Promise<T> {
    const lock = at(".lock");
    await mkdir(cfg.dir, { recursive: true });
    for (;;) {
      try { await mkdir(lock); break; }
      catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
        // The one who had it is gone: it would have said so every few seconds.
        const s = await stat(lock).catch(() => null);
        if (s && Date.now() - s.mtimeMs > C.lockStaleMs) await rm(lock, { recursive: true, force: true });
        else await new Promise((r) => setTimeout(r, C.lockWaitMs));
        if (closed) throw new Error("The server is stopping");
      }
    }
    const alive = setInterval(() => { const t = new Date(); void utimes(lock, t, t).catch(() => undefined); }, C.lockStaleMs / 4);
    try { return await fn(); } finally { clearInterval(alive); await rm(lock, { recursive: true, force: true }); }
  }

  // ---------------------------------------------------------------- compiled pages
  const drawers = new Map<string, Drawer>();
  const drawerOf = (version: string) => { let d = drawers.get(version); if (!d) drawers.set(version, (d = createDrawer(at("builds", version)))); return d; };
  let failed: string | null = null;
  /** Call with the lock. */
  async function build(version: string, parts: Parts): Promise<void> {
    if (await exists(at("builds", version, "server"))) return;
    const work = at(".work", randomUUID());
    try {
      await mkdir(at("builds"), { recursive: true });
      await rm(at(".work"), { recursive: true, force: true });
      await compile(parts, work, `${work}.out`, C.compileMs, stopping.signal);
      await cp(join(`${work}.out`, "client/assets/shop"), at("assets"), { recursive: true });
      await rename(`${work}.out`, at("builds", version));
    } finally { await rm(at(".work"), { recursive: true, force: true }); }
  }
  let live: { version: string | null; at: number } = { version: null, at: 0 };
  /** The version visitors get. Another server process may have changed it. */
  async function liveVersion(): Promise<string | null> {
    if (Date.now() - live.at > 1000) live = { version: await readFile(at("live.json"), "utf8").then((t) => String(JSON.parse(t).version), () => null), at: Date.now() };
    return live.version;
  }
  let onDemand: Promise<string> | null = null;
  /** Without publishing, pages are compiled the first time one is needed. */
  function compiled(): Promise<string> {
    onDemand ??= (async () => {
      const parts = await partsNow(), version = await versionOf(parts);
      if (!(await exists(at("builds", version, "server")))) await locked(() => build(version, parts));
      return version;
    })();
    onDemand.catch(() => { onDemand = null; });
    return onDemand;
  }

  // ---------------------------------------------------------------- publishing
  let mine: string | null = null;
  async function publish(): Promise<void> {
    await locked(async () => {
      Object.assign(status, { state: "publishing", done: 0, total: 0, problems: [] });
      const parts = await partsNow(), wanted = await versionOf(parts), before = await liveVersion();
      let version = wanted;
      if (wanted === failed) version = before ?? "";
      else {
        try { await build(wanted, parts); status.error = null; failed = null; }
        catch (e) {
          if (closed) throw e;
          failed = wanted;
          status.error = { message: (e as Error).message, log: e instanceof CompileError ? e.log : null, at: new Date().toISOString() };
          console.error(`The shop's pages couldn't be compiled: ${(e as Error).message}`);
          version = before ?? "";
        }
      }
      if (!version) { status.state = "failed"; return; }

      const now = await siteNow(db, true), list = [...addresses(now)], drawer = drawerOf(version), indexFile = at("pages", version, "index.json");
      const had: Record<string, string> = await readFile(indexFile, "utf8").then(JSON.parse, () => ({})), has: Record<string, string> = {};
      status.total = list.length;
      const problem = (address: string, message: string) => { if (status.problems.length < 50) status.problems.push({ address, message: message.split("\n")[0].slice(0, 300) }); };
      const queue = list[Symbol.iterator]();
      const worker = async () => {
        for (const address of queue) {
          if (closed) throw new Error("The server is stopping");
          try {
            const page = await pageAt(now, address);
            if (page) {
              const print = fingerprint(page.data);
              if (had[address] !== print) {
                const d = await drawer.draw(page.data);
                await replace(at("pages", version, fileOf(address)), d.html);
                // Shown without the theme and addons' blocks, until it can be drawn with them: it is tried again each time.
                if (d.failed) { problem(address, `Shown without the theme and addons' blocks: ${d.failed}`); has[address] = `${print}!`; continue; }
              }
              has[address] = print;
            }
          } catch (e) {
            if (had[address]) has[address] = had[address];
            problem(address, (e as Error).message);
            console.error(`The page ${address} couldn't be drawn`, e);
          } finally { if (++status.done % 100 === 0) await breathe(); }
        }
      };
      await Promise.all(Array.from({ length: C.drawAtOnce }, worker));
      for (const gone of Object.keys(had)) if (!(gone in has)) await rm(at("pages", version, fileOf(gone)), { force: true });
      if (JSON.stringify(had) !== JSON.stringify(has)) await replace(indexFile, JSON.stringify(has));
      if (version !== before) {
        await replace(at("live.json"), JSON.stringify({ version, at: new Date().toISOString() }));
        live = { version, at: Date.now() };
        await tidy(version, before);
      }
      mine = version;
      Object.assign(status, { state: status.error ? "failed" : "published", pages: Object.keys(has).length, publishedAt: new Date().toISOString() });
    });
  }
  /** The version before stays, for pages that browsers still have open; older ones go, and scripts nobody had for a month. */
  async function tidy(version: string, before: string | null) {
    // Also what someone is looking at before using it.
    const looked = async (v: string) => { const s = await stat(at("builds", v, LOOKED)).catch(() => null); return !!s && Date.now() - s.mtimeMs < C.keepPreviewMs; };
    for (const kind of ["builds", "pages"]) for (const v of await readdir(at(kind)).catch(() => [])) if (v !== version && v !== before && !(await looked(v))) { drawers.get(v)?.close(); drawers.delete(v); await rm(at(kind, v), { recursive: true, force: true }); }
    const used = new Set<string>();
    for (const v of [version, before]) if (v) for (const f of await readdir(at("builds", v, "client/assets/shop")).catch(() => [])) used.add(f);
    for (const f of await readdir(at("assets")).catch(() => [])) if (!used.has(f) && Date.now() - (await stat(at("assets", f))).mtimeMs > C.keepAssetsMs) await rm(at("assets", f), { force: true });
  }

  let timer: NodeJS.Timeout | undefined, due = Infinity, running: Promise<void> | null = null;
  /** Publishes soon: changes that come together are published together. */
  function schedule(ms: number) {
    if (!cfg.publish || closed || Date.now() + ms >= due) return;
    clearTimeout(timer);
    due = Date.now() + ms;
    timer = setTimeout(run, ms);
    timer.unref();
  }
  function run() {
    if (running) { timer = setTimeout(run, 50); return; }
    due = Infinity;
    running = publish().catch((e) => { if (!closed) { console.error("The shop couldn't be published", e); Object.assign(status, { state: "failed", error: status.error ?? { message: (e as Error).message, log: null, at: new Date().toISOString() } }); schedule(C.retryMs); } }).finally(() => { running = null; });
  }

  // Other server processes change things too: they count their changes in the database.
  const versions = async () => `${(await db.meta.get("site"))?.version ?? 0}:${await catalogueVersion(db)}`;
  let seen = "", poll: NodeJS.Timeout | undefined;
  const forget = onCatalogueChange(db, () => schedule(C.debounceMs));

  return {
    cfg,
    /** A change that is about to be published counts as publishing. */
    status: (): SiteStatus => ({ ...status, state: cfg.publish && (running || due - Date.now() < 1000) ? "publishing" : status.state }),
    /** The designs, the settings or the addons changed. */
    async changed(): Promise<void> {
      onDemand = null;
      try { await db.meta.insert({ id: "site", version: 0 }); } catch (e) { if (!(e instanceof DuplicateKeyError)) throw e; }
      await db.meta.updateWhere("site", {}, { inc: { version: 1 } });
      schedule(C.debounceMs);
    },
    /** An order was placed or changed. Pages only say whether something is sold out, so this can wait a little. */
    async stockChanged(ids: string[]): Promise<void> { await searchFor(db).stockChanged(ids); schedule(C.stockMs); },
    /** Again, also what failed. */
    publishNow() { failed = null; schedule(0); },
    /** Resolves when everything changed so far can be seen by visitors (or after `ms`). */
    async settled(ms: number = C.settleMs): Promise<void> { const end = Date.now() + ms; while (cfg.publish && !closed && (running || due !== Infinity) && Date.now() < end) await new Promise((r) => setTimeout(r, 25)); },

    /** The finished file of an address. "preparing": nothing has been published yet. */
    async file(address: string): Promise<string | null | "preparing"> {
      if (!cfg.publish) return null;
      const version = await liveVersion();
      if (!version) return "preparing";
      const f = at("pages", version, fileOf(address));
      return (await exists(f)) ? f : null;
    },
    /** Draws a page that isn't made in advance (a search, filters), or not yet. */
    async draw(data: PageData): Promise<string> {
      const version = cfg.publish ? await liveVersion() : await compiled();
      if (!version) throw new Error("The shop's pages are being prepared");
      return (await drawerOf(version).draw(data)).html;
    },
    /** Compiles the pages with another theme (null: none), without using them. Throws when they can't be. */
    async prepareTheme(theme: ThemeSource | null): Promise<string> {
      const parts = await partsNow(theme), version = await versionOf(parts);
      await locked(async () => { await build(version, parts); await writeFile(at("builds", version, LOOKED), ""); });
      return version;
    },
    /** A page as it looks in a version that was prepared. null: it isn't there any more. */
    async drawPreview(version: string, data: PageData): Promise<string | null> { return (await exists(at("builds", version, "server"))) ? (await drawerOf(version).draw(data)).html : null; },
    assetFile: (name: string) => at("assets", name),

    async start(): Promise<void> {
      if (!cfg.publish) return;
      seen = await versions();
      schedule(0);
      poll = setInterval(async () => {
        try {
          const v = await versions();
          if (v !== seen) { seen = v; forgetSettings(db); schedule(C.debounceMs); }
          // While an update is rolled out, a server of the old version may put its pages back. Once it is gone, ours stay.
          else if (mine && !running && (await liveVersion()) !== mine) schedule(C.retryMs);
        } catch (e) { console.error("The shop's changes couldn't be read", e); }
      }, C.pollMs);
      poll.unref();
    },
    async close(): Promise<void> {
      closed = true;
      stopping.abort();
      forget(); clearInterval(poll); clearTimeout(timer);
      await running;
      for (const d of drawers.values()) d.close();
    },
  };
}
export type Site = ReturnType<typeof createSite>;
