// Draws pages with a compiled version of the shop, in a process of its own that is started when it is needed.
import { fork, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PageData } from "../src/lib/data.ts";

const CHILD = fileURLToPath(new URL("./drawer-child.mjs", import.meta.url));
/** `failed`: the page was drawn without the theme and addons' blocks, and why. */
export interface Drawn { html: string; failed?: string }
export interface Drawer { draw(page: PageData): Promise<Drawn>; close(): void }

export function createDrawer(version: string, opts: { memoryMb?: number; startMs?: number; drawMs?: number; idleMs?: number } = {}): Drawer {
  const { memoryMb = 256, startMs = 15_000, drawMs = 10_000, idleMs = 5 * 60_000 } = opts;
  const server = join(version, "server"), waiting = new Map<number, { ok: (d: Drawn) => void; no: (e: Error) => void; timer: NodeJS.Timeout }>();
  let running: Promise<ChildProcess> | null = null, next = 0, idle: NodeJS.Timeout | undefined;

  function start(): Promise<ChildProcess> {
    const child = fork(CHILD, [join(server, "entry.mjs")], {
      cwd: server, env: { NODE_ENV: "production" }, serialization: "advanced", stdio: ["ignore", "ignore", "pipe", "ipc"],
      execArgv: ["--permission", `--allow-fs-read=${server}/`, `--allow-fs-read=${CHILD}`, `--max-old-space-size=${memoryMb}`, "--no-experimental-sqlite", "--disable-warning=ExperimentalWarning"],
    });
    let errors = "";
    child.stderr!.on("data", (d: Buffer) => { errors = (errors + d.toString()).slice(-2000); });
    return new Promise((ok, no) => {
      const timer = setTimeout(() => { child.kill("SIGKILL"); no(new Error("The pages took too long to start")); }, startMs);
      child.on("message", (m: { ready?: true; id: number; drawn?: Drawn; error?: string }) => {
        if (m.ready) {
          clearTimeout(timer);
          // Waiting for work doesn't keep the server from ending. (Pages that are being drawn have timers that do.)
          child.unref(); child.channel?.unref(); (child.stderr as unknown as { unref?: () => void }).unref?.();
          return ok(child);
        }
        const w = waiting.get(m.id);
        waiting.delete(m.id);
        if (!w) return undefined;
        clearTimeout(w.timer);
        return m.error === undefined ? w.ok(m.drawn!) : w.no(new Error(m.error));
      });
      child.on("error", (e) => { clearTimeout(timer); no(e); });
      child.on("exit", (code, signal) => {
        clearTimeout(timer);
        running = null;
        const e = new Error(`The process that draws the pages ended (${signal ?? code}). ${errors.trim()}`.trim());
        no(e);
        for (const [id, w] of waiting) { clearTimeout(w.timer); waiting.delete(id); w.no(e); }
      });
    });
  }
  const close = () => { clearTimeout(idle); const r = running; running = null; r?.then((c) => { if (c.connected) c.disconnect(); }, () => undefined); };
  return {
    async draw(page) {
      clearTimeout(idle);
      idle = setTimeout(() => { if (!waiting.size) close(); }, idleMs);
      idle.unref();
      running ??= start().catch((e) => { running = null; throw e; });
      const child = await running;
      return new Promise((ok, no) => {
        const id = ++next;
        // One that never ends can only be stopped with the process.
        const timer = setTimeout(() => child.kill("SIGKILL"), drawMs);
        waiting.set(id, { ok, no, timer });
        child.send({ id, page }, (e) => { if (e) { clearTimeout(timer); if (waiting.delete(id)) no(e); } });
      });
    },
    close,
  };
}
