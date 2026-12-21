// Runs inside an addon's own process (see ../process.ts for how it is started). First it closes what Node's permission
// model leaves open, then it loads the addon, then it answers calls. Everything an addon can do beyond computing goes
// through messages to the shop, which checks each one: this file is a convenience for addon authors, not the guard.
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import { pathToFileURL } from "node:url";

const send = process.send.bind(process);
const onMessage = process.on.bind(process, "message");
const exit = process.exit.bind(process);

// The permission model blocks files, network, programs, threads and native code, but not signals: without this an addon
// could stop the shop, slow it down or switch its debugger on. (node:sqlite, which opens files outside the permission
// model, is switched off with a flag.)
const forbid = (name) => () => { throw Object.assign(new Error(`Addons can't use ${name}`), { code: "ERR_ADDON_FORBIDDEN" }); };
for (const k of ["kill", "_kill", "_debugProcess", "_debugEnd", "binding", "_linkedBinding", "dlopen", "send", "disconnect"]) {
  if (k in process) Object.defineProperty(process, k, { value: forbid(`process.${k}`), writable: false, configurable: false, enumerable: false });
}
os.setPriority = forbid("os.setPriority");
Object.freeze(os);
syncBuiltinESMExports();

// ------------------------------------------------------------------ asking the shop
let next = 0;
const waiting = new Map();
const error = (e) => Object.assign(new Error(e.message), { name: "OpenShopError", code: e.code });
const ask = (call, op, args) => new Promise((ok, no) => { const id = ++next; waiting.set(id, { ok, no }); send({ t: "ask", id, call, op, args }); });

function context(call, info) {
  const a = (op) => (...args) => ask(call, op, args);
  const text = (v) => (v instanceof Error ? v.stack ?? v.message : typeof v === "string" ? v : JSON.stringify(v));
  const log = (level) => (...v) => { void ask(call, "log", [level, v.map(text).join(" ")]).catch(() => undefined); };
  return Object.freeze({
    addon: Object.freeze({ ...info }),
    log: Object.freeze({ info: log("info"), warn: log("warn"), error: log("error") }),
    settings: Object.freeze({ get: a("settings.get") }),
    secrets: Object.freeze({ read: a("secrets.read") }),
    async fetch(url, o = {}) {
      const body = o.body instanceof Uint8Array ? { base64: Buffer.from(o.body).toString("base64") } : o.body;
      const r = await ask(call, "fetch", [String(url), { method: o.method, headers: o.headers && Object.fromEntries(o.headers instanceof Headers ? o.headers : Object.entries(o.headers)), body, basicAuth: o.basicAuth, timeoutMs: o.timeoutMs }]);
      const bytes = Buffer.from(r.base64, "base64");
      return { ok: r.status >= 200 && r.status < 300, status: r.status, headers: new Headers(r.headers), bytes: async () => new Uint8Array(bytes), text: async () => bytes.toString("utf8"), json: async () => JSON.parse(bytes.toString("utf8")) };
    },
    checkout: Object.freeze({ changed: a("checkout.changed") }),
    data: Object.freeze({
      collection: (name) => Object.freeze(Object.fromEntries(["insert", "get", "find", "count", "update", "updateWhere", "delete", "deleteWhere"].map((m) => [m, (...args) => ask(call, `data.${m}`, [name, ...args])]))),
      batch: a("data.batch"),
    }),
    fields: Object.freeze({ get: a("fields.get"), set: a("fields.set"), find: a("fields.find") }),
    orders: Object.freeze({ get: a("orders.get"), find: a("orders.find"), setStatus: a("orders.setStatus") }),
    products: Object.freeze({ get: a("products.get"), find: a("products.find"), update: a("products.update") }),
    customers: Object.freeze({ get: a("customers.get"), find: a("customers.find"), update: a("customers.update") }),
  });
}

// ------------------------------------------------------------------ answering calls
let addon;
const names = (o) => Object.keys(o ?? {}).filter((k) => typeof o[k] === "function");
const HOOKS = ["onInstall", "onUpgrade", "onEnable", "onDisable", "onConfigure", "onUninstall"];
onMessage(async (m) => {
  if (m.t === "ping") return send({ t: "pong" });
  if (m.t === "answer") { const w = waiting.get(m.id); waiting.delete(m.id); return m.error ? w?.no(error(m.error)) : w?.ok(m.value); }
  if (m.t !== "call") return undefined;
  try {
    const own = (o, k) => (o && Object.hasOwn(o, k) ? o[k] : undefined);
    const fn = m.event ? own(addon.events, m.event) : m.action ? own(addon.actions, m.action) : m.shopAction ? own(addon.shopActions, m.shopAction) : m.checkout ? addon.checkout : m.options ? addon.chargeOptions : addon[m.hook];
    const value = typeof fn === "function" ? await fn.call(addon, context(m.id, m.info), m.input, m.caller) : undefined;
    return send({ t: "result", id: m.id, value: value === undefined ? null : value });
  } catch (e) {
    return send({ t: "result", id: m.id, error: { message: String(e?.message ?? e).slice(0, 2000), stack: String(e?.stack ?? "").slice(0, 4000) } });
  }
});
// The shop stopped: so does the addon.
process.on("disconnect", () => exit(0));

try {
  const loaded = await import(pathToFileURL(process.argv[2]).href);
  addon = loaded.default;
  if (!addon || typeof addon !== "object") throw new Error("the module needs a default export with the addon's hooks");
  send({ t: "ready", hooks: HOOKS.filter((h) => typeof addon[h] === "function"), events: names(addon.events), actions: names(addon.actions), shopActions: names(addon.shopActions), checkout: typeof addon.checkout === "function", options: typeof addon.chargeOptions === "function" });
} catch (e) {
  send({ t: "failed", error: String(e?.stack ?? e).slice(0, 4000), message: String(e?.message ?? e).slice(0, 1000) }, () => exit(1));
}
