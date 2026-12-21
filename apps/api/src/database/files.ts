// Which database is in use can't be written in the database itself. It is in a folder next to the addons, which every
// server of the shop shares (ADDONS_DIR): small JSON files, each replaced as a whole.
import { randomUUID } from "node:crypto";
import { link, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Values } from "@openshop/addons";

/** A database and how to open it. `secrets` are encrypted (see addons/secrets.ts). */
export interface Choice {
  id: string; driver: string; name: string; about: string;
  values: Values; secrets: Record<string, string>;
  /** Of a driver that isn't part of OpenShop: exactly what was installed. */
  files: { fingerprint: string; dependencies: string | null } | null;
  since: string; by: string;
}
export interface Move {
  id: string; holder: string; by: string; startedAt: string; endedAt: string | null;
  /** copying: the shop goes on. closing: changes wait. */
  state: "copying" | "closing" | "done" | "failed" | "cancelled";
  from: { name: string; about: string }; to: Choice;
  progress: { pass: number; collection: string | null; documents: number; total: number; different: number | null };
  /** Set when whoever moves it showed last that it is still at it. */
  beat: string;
  error: string | null;
}
/** What one server says about the move that is going on. */
export interface Answer { move: string; state: "ready" | "held" | "failed"; error?: string }

export function createFiles(addonsDir: string) {
  const dir = join(addonsDir, ".database"), servers = join(dir, "servers");
  const read = async <T>(file: string): Promise<T | null> => {
    try { return JSON.parse(await readFile(join(dir, file), "utf8")) as T; }
    catch (e) { if (["ENOENT", "ENOTDIR"].includes((e as NodeJS.ErrnoException).code ?? "")) return null; throw new Error(`${join(dir, file)} can't be read: ${(e as Error).message}`); }
  };
  const write = async (file: string, v: unknown): Promise<void> => {
    await mkdir(servers, { recursive: true, mode: 0o700 });
    const to = join(dir, file), tmp = `${to}.${randomUUID()}.new`;
    await writeFile(tmp, `${JSON.stringify(v, null, 1)}\n`, { mode: 0o600, flush: true });
    await rename(tmp, to);
  };
  return {
    dir,
    current: () => read<Choice>("current.json"), setCurrent: (c: Choice) => write("current.json", c),
    move: () => read<Move>("move.json"), setMove: (m: Move) => write("move.json", m),
    /** Only one server can take it. */
    async takeLock(server: string): Promise<boolean> {
      await mkdir(servers, { recursive: true, mode: 0o700 });
      try { await writeFile(join(dir, "lock"), JSON.stringify(server), { flag: "wx", mode: 0o600 }); return true; } catch (e) { if ((e as NodeJS.ErrnoException).code === "EEXIST") return false; throw e; }
    },
    lockAgeMs: async () => { const s = await stat(join(dir, "lock")).catch(() => null); return s ? Date.now() - s.mtimeMs : Infinity; },
    /** Of this server; of any without one. */
    async releaseLock(server?: string): Promise<void> { if (server === undefined || (await read<string>("lock").catch(() => null)) === server) await rm(join(dir, "lock"), { force: true }); },
    /**
     * Whether the shop is on the new database is decided once, by whoever comes first: the server that moves it ("commit"), or
     * another one that hasn't heard from it for too long ("abandon"). Everyone gets the answer that counts. It doesn't
     * depend on clocks: a file can only be made once under a name.
     */
    async decide(move: string, d: "commit" | "abandon"): Promise<"commit" | "abandon"> {
      const file = `decision-${move}.json`, tmp = `${file}.${randomUUID()}`;
      await write(tmp, d);
      try { await link(join(dir, tmp), join(dir, file)); return d; }
      catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; return (await read<"commit" | "abandon">(file))!; }
      finally { await rm(join(dir, tmp), { force: true }); }
    },
    async forgetDecisions(): Promise<void> { for (const f of await readdir(dir)) if (f.startsWith("decision-")) await rm(join(dir, f), { force: true }); },
    requestCancel: (move: string) => write("cancel.json", { move }),
    cancelRequested: async (move: string) => (await read<{ move: string }>("cancel.json"))?.move === move,
    answer: (server: string, a: Answer | null) => write(join("servers", `${server}.json`), a),
    answerOf: (server: string) => read<Answer>(join("servers", `${server}.json`)),
    leave: (server: string) => rm(join(servers, `${server}.json`), { force: true }),
    /** Servers that showed themselves within `goneMs`. Forgets the others after a day. `me` has just done so: that is "now", whatever clock the disk has. */
    async servers(me: string, goneMs: number): Promise<string[]> {
      const out: string[] = [], now = (await stat(join(servers, `${me}.json`)).catch(() => null))?.mtimeMs ?? Date.now();
      for (const f of await readdir(servers).catch(() => [] as string[])) {
        const s = await stat(join(servers, f)).catch(() => null);
        if (!s || !f.endsWith(".json")) continue;
        if (now - s.mtimeMs < goneMs) out.push(f.slice(0, -5)); else if (now - s.mtimeMs > 86_400_000) await rm(join(servers, f), { force: true });
      }
      return out.sort();
    },
  };
}
export type Files = ReturnType<typeof createFiles>;
