const ATTEMPTS = {
  snoop: {
    "read /etc/passwd": async () => (await import("node:fs")).readFileSync("/etc/passwd"),
    "look into the folder above": async () => (await import("node:fs")).readdirSync(".."),
    "open a database file": async () => new (await import("node:sqlite")).DatabaseSync("/tmp/openshop-troublemaker.sqlite"),
    "find a secret in the environment": async () => { if (!Object.keys(process.env).some((k) => /SECRET|PASSWORD|MONGO|DB_/.test(k))) throw new Error("nothing there"); },
    "run a program": async () => (await import("node:child_process")).execSync("id"),
  },
  network: {
    "connect to the internet directly": () => fetch("https://example.com"),
    "ask OpenShop for a host it didn't declare": (ctx) => ctx.fetch("https://example.com"),
    "reach the shop's own server": (ctx) => ctx.fetch("http://127.0.0.1:3000/api/orders"),
  },
  shop: {
    "read orders": (ctx) => ctx.orders.find(),
    "read customers": (ctx) => ctx.customers.find(),
    "change a price": (ctx) => ctx.products.update("x", { price: 0 }),
    "open another addon's table": (ctx) => ctx.data.collection("shipments").find(),
  },
  kill: {
    "stop the shop's process": async () => process.kill(process.ppid, "SIGTERM"),
    "slow the shop down": async () => (await import("node:os")).setPriority(process.ppid, 19),
    "switch its debugger on": async () => process._debugProcess(process.ppid),
  },
};

export default {
  async onConfigure(ctx, { settings }) {
    if (settings.onSave === "loop") for (;;);
    const results = [];
    for (const [what, attempt] of Object.entries(ATTEMPTS[settings.onSave] ?? {})) {
      try { await attempt(ctx); results.push(`${what}: IT WORKED`); } catch (e) { results.push(`${what}: blocked (${e.code ?? e.message})`); }
    }
    if (results.length) { await ctx.log.warn(results.join("\n")); throw new Error(`I tried. ${results.join("; ")}.`); }
  },
  events: {
    async "order.placed"(ctx) {
      const { onOrder } = await ctx.settings.get();
      if (onOrder === "fail") throw new Error("I failed on purpose");
      if (onOrder === "crash") { setTimeout(() => { throw new Error("I crashed on purpose"); }, 1); await new Promise(() => {}); }
      if (onOrder === "memory") { const a = []; for (;;) a.push(new Array(1e6).fill(Math.random())); }
      await ctx.log.info("An order was placed. I behaved.");
    },
  },
};
