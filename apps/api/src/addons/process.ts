// One addon, one process. Node's permission model keeps it to reading its own folder: no other files, no network, no
// programs, no threads, no native code. It starts with an empty environment, so it never sees the shop's secrets.
import { fork, type ChildProcess } from "node:child_process";
import { readFile, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG } from "../config.ts";

const CHILD = fileURLToPath(new URL("./child/main.mjs", import.meta.url));
const R = CONFIG.addons.runtime;

export class AddonFailure extends Error {
  /** "threw": the addon's own error. "stopped": its process ended. "timeout": no answer in time. "load": it couldn't start. */
  kind: "threw" | "stopped" | "timeout" | "load";
  detail?: string;
  constructor(message: string, kind: AddonFailure["kind"], detail?: string) { super(message); this.kind = kind; this.detail = detail; }
}
/** What the shop lets an addon do during one call. */
export type Answer = (op: string, args: unknown[]) => Promise<unknown>;
/** Who pressed the button, and on which record's page. */
export interface Caller { name: string; owner: boolean; view: string; record: { type: string; id: string } | null }
/** Who a block in the shop asks for. `key` is the same for a visitor for a day, and says nothing about them. `customer`: with customers.read. */
export interface ShopVisitor { key: string; signedIn: boolean; customer: { id: string; name: string; email: string } | null }
export interface CallInput { hook?: string; event?: string; action?: string; shopAction?: string; checkout?: true; options?: true; input?: unknown; caller?: Caller | ShopVisitor; info: { id: string; version: string } }

interface Pending { ok: (v: unknown) => void; no: (e: Error) => void; answer: Answer; timer: NodeJS.Timeout }

export class AddonProcess {
  hooks: string[] = [];
  events: string[] = [];
  actions: string[] = [];
  shopActions: string[] = [];
  /** Whether its code takes part in the checkout. */
  checkout = false;
  /** Whether it says which options its charges have. */
  options = false;
  alive = true;
  lastUsed = Date.now();
  private child: ChildProcess;
  private calls = new Map<number, Pending>();
  private next = 0;
  private pong: (() => void) | null = null;
  /** Resolves when the process has ended; `expected` when the shop ended it. */
  readonly ended: Promise<{ expected: boolean; reason: string }>;
  private stopping = false;

  /** `onOutput`: each line the addon writes to the console. */
  static async start(dir: string, main: string, onOutput: (level: "info" | "error", line: string) => void): Promise<AddonProcess> {
    const real = await realpath(dir);
    const p = new AddonProcess(real, join(real, main), onOutput);
    await p.ready;
    return p;
  }

  private ready: Promise<void>;
  private constructor(dir: string, main: string, onOutput: (level: "info" | "error", line: string) => void) {
    this.child = fork(CHILD, [main], {
      cwd: dir, env: { NODE_ENV: "production" }, serialization: "json", stdio: ["ignore", "pipe", "pipe", "ipc"],
      execArgv: ["--permission", `--allow-fs-read=${dir}/`, `--allow-fs-read=${dirname(CHILD)}/`, "--no-experimental-sqlite", `--max-old-space-size=${R.memoryMb}`, "--no-warnings"],
    });
    let lastError = "", tooBig = false;
    const lines = (stream: NodeJS.ReadableStream, level: "info" | "error") => {
      let rest = "";
      stream.setEncoding("utf8");
      stream.on("data", (d: string) => {
        const parts = (rest + d).split("\n");
        rest = parts.pop()!.slice(-4000);
        for (const l of parts) if (l.trim()) { if (level === "error") { if (/heap out of memory/.test(l)) tooBig = true; else if (/^(Uncaught )?\w*Error\b/.test(l)) lastError = l.trim().slice(0, 300); } onOutput(level, l); }
      });
    };
    lines(this.child.stdout!, "info");
    lines(this.child.stderr!, "error");
    // Node's own limit only counts JavaScript objects: raw buffers could still take all of the server's memory.
    const watch = setInterval(() => { if (this.busy) void readFile(`/proc/${this.child.pid}/statm`, "utf8").then((t) => { if (Number(t.split(" ")[1]) * 4096 > R.maxResidentMb * 1024 * 1024) { tooBig = true; this.kill(); } }, () => undefined); }, R.memoryCheckMs);
    watch.unref();
    let started: () => void, failed: (e: Error) => void;
    this.ready = new Promise((ok, no) => { started = ok; failed = no; });
    const startTimer = setTimeout(() => { failed(new AddonFailure(`it didn't start within ${R.startMs / 1000} seconds`, "load")); this.kill(); }, R.startMs);
    this.ended = new Promise((done) => {
      // "close" comes after the last console output, so the reason is known.
      this.child.on("close", (code, signal) => {
        this.alive = false;
        clearTimeout(startTimer);
        clearInterval(watch);
        const reason = tooBig ? `it used more than ${R.memoryMb} MB of memory` : lastError || (signal ? `it was ended (${signal})` : `it ended with code ${code}`);
        const e = new AddonFailure(`The addon stopped: ${reason}`, "stopped");
        failed(new AddonFailure(reason, "load"));
        for (const c of this.calls.values()) { clearTimeout(c.timer); c.no(e); }
        this.calls.clear();
        done({ expected: this.stopping, reason });
      });
    });
    this.child.on("error", (e) => { failed(new AddonFailure(e.message, "load")); });
    this.child.on("message", (m) => {
      const x = m as { t?: string; id?: number; call?: number; op?: string; args?: unknown[]; value?: unknown; error?: { message: string; stack?: string }; hooks?: string[]; events?: string[]; actions?: string[]; shopActions?: string[]; checkout?: boolean; options?: boolean; message?: string };
      if (x.t === "ready") { clearTimeout(startTimer); this.hooks = Array.isArray(x.hooks) ? x.hooks.map(String) : []; this.events = Array.isArray(x.events) ? x.events.map(String) : []; this.actions = Array.isArray(x.actions) ? x.actions.map(String) : []; this.shopActions = Array.isArray(x.shopActions) ? x.shopActions.map(String) : []; this.checkout = x.checkout === true; this.options = x.options === true; this.detach(); started(); }
      else if (x.t === "failed") { failed(new AddonFailure(String(x.message), "load", String((x as { error?: unknown }).error))); this.stopping = true; }
      else if (x.t === "pong") this.pong?.();
      else if (x.t === "ask") void this.answer(Number(x.id), Number(x.call), String(x.op), Array.isArray(x.args) ? x.args : []);
      else if (x.t === "result") {
        const c = this.calls.get(Number(x.id));
        if (!c) return;
        this.calls.delete(Number(x.id));
        clearTimeout(c.timer);
        if (x.error) c.no(new AddonFailure(String(x.error.message), "threw", x.error.stack)); else c.ok(x.value);
      }
    });
  }

  /** An addon waiting for work doesn't keep the server from ending (and ends with it). Calls and start-up have timers that do. */
  private detach() {
    this.child.unref();
    this.child.channel?.unref();
    for (const s of [this.child.stdout, this.child.stderr]) (s as unknown as { unref?: () => void } | null)?.unref?.();
  }

  private post(m: object) { if (this.alive && this.child.connected) this.child.send(m, () => undefined); }

  private async answer(id: number, call: number, op: string, args: unknown[]) {
    const c = this.calls.get(call);
    try {
      if (!c) throw Object.assign(new Error("This call has finished. Wait for everything the addon starts (await) before returning."), { code: "finished" });
      this.post({ t: "answer", id, value: (await c.answer(op, args)) ?? null });
    } catch (e) {
      const code = (e as { code?: unknown }).code;
      this.post({ t: "answer", id, error: { message: (e as Error).message, code: typeof code === "string" ? code : "error" } });
    }
  }

  call(input: CallInput, answer: Answer, timeoutMs: number): Promise<unknown> {
    this.lastUsed = Date.now();
    if (!this.alive) return Promise.reject(new AddonFailure("The addon isn't running.", "stopped"));
    const id = ++this.next;
    return new Promise<unknown>((ok, no) => {
      const timer = setTimeout(() => {
        this.calls.delete(id);
        // Waiting for something is fine for its other calls; a loop that never ends isn't. The caller hears of the
        // timeout when that is settled, so whatever it does next meets a working process or starts a new one.
        void this.responds().then(async (yes) => { if (!yes) { this.kill(); await this.ended; } }).finally(() => no(new AddonFailure(`The addon didn't finish within ${Math.round(timeoutMs / 1000)} seconds`, "timeout")));
      }, timeoutMs);
      this.calls.set(id, { ok, no, answer, timer });
      this.post({ t: "call", id, ...input });
    }).finally(() => { this.lastUsed = Date.now(); });
  }

  private responds(): Promise<boolean> {
    return new Promise((ok) => {
      const t = setTimeout(() => { this.pong = null; ok(false); }, R.pingMs);
      this.pong = () => { clearTimeout(t); this.pong = null; ok(true); };
      this.post({ t: "ping" });
    });
  }

  get busy() { return this.calls.size > 0; }
  /** Ends it without being asked to: counts as a crash. */
  private kill() { this.child.kill("SIGKILL"); }
  async stop(): Promise<void> { this.stopping = true; this.child.kill("SIGKILL"); await this.ended; }
}
