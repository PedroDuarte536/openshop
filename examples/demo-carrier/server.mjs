// A pretend carrier for trying out the sample addons, on this computer only. It accepts one API key, keeps everything in
// memory, and has a page (http://localhost:4010) that shows what it received and lets you break it.
//
//   node examples/demo-carrier/server.mjs
import { createServer } from "node:http";

const PORT = Number(process.env.PORT ?? 4010), KEY = "acme-demo-key";
const STEPS = ["label created", "collected", "on its way", "delivered"];
let mode = "working", next = 1001;
const shipments = new Map(), byKey = new Map(), shops = new Set(), log = [];
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

const page = () => `<!doctype html><meta charset="utf-8"><title>Acme, the pretend carrier</title><meta http-equiv="refresh" content="3">
<style>body{font:16px/1.5 system-ui;max-width:900px;margin:32px auto;padding:0 20px;color:#141a33}table{border-collapse:collapse;width:100%;margin:8px 0 24px}td,th{padding:7px 10px;border-bottom:1px solid #e1e5ee;text-align:left}button{font:inherit;padding:8px 14px;border-radius:9px;border:1.5px solid #ccd;background:#fff;cursor:pointer}button.on{background:#2b4bff;color:#fff}code{background:#f1f3ff;padding:2px 6px;border-radius:5px}form{display:flex;gap:8px}.hint{background:#fff6e3;border-left:4px solid #e39a12;padding:10px 14px}</style>
<h1>Acme, the pretend carrier</h1><p>API key: <code>${KEY}</code>. Connected shops: <b>${shops.size ? [...shops].map(esc).join(", ") : "none"}</b></p>
<form method="post" action="/mode">${[["working", "Working"], ["down", "Down (answers 503)"], ["slow", "Very slow (20 s)"]].map(([v, l]) => `<button name="mode" value="${v}" class="${mode === v ? "on" : ""}">${l}</button>`).join("")}</form>
${shops.size ? "" : "<p class=hint><b>No shop has connected since this page was started.</b> In the backoffice, open Addons: Acme Parcel has to say <b>On</b>, or no orders arrive here. (If it is on and only this carrier was restarted, orders still arrive.)</p>"}
<h2>Shipments</h2><table><tr><th>Number</th><th>Order</th><th>To</th><th>Service</th><th>Weight</th><th>State</th></tr>${[...shipments.values()].reverse().map((s) => `<tr><td>${s.id}</td><td>${esc(s.orderId.slice(0, 8))}</td><td>${esc(s.to)}</td><td>${esc(s.service)}</td><td>${s.grams ? `${s.grams} g` : "not given"}</td><td>${s.cancelled ? "cancelled" : STEPS[s.step]}</td></tr>`).join("") || "<tr><td colspan=6>None yet. Place an order in the shop while Acme Parcel is on.</td></tr>"}</table>
<h2>Requests</h2><table>${log.slice(-15).reverse().map((l) => `<tr><td>${l.at}</td><td>${esc(l.what)}</td><td>${l.status}</td></tr>`).join("") || "<tr><td>None yet</td></tr>"}</table>`;

createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  const url = new URL(req.url, "http://x"), path = url.pathname;
  if (path === "/favicon.ico") return res.writeHead(404).end();
  if (path === "/") return res.writeHead(200, { "content-type": "text/html" }).end(page());
  if (path === "/mode") { mode = new URLSearchParams(body).get("mode") ?? mode; return res.writeHead(303, { location: "/" }).end(); }
  const answer = (status, data) => { log.push({ at: new Date().toLocaleTimeString("en-GB"), what: `${req.method} ${path}`, status }); res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(data)); };
  if (mode === "slow") await new Promise((r) => setTimeout(r, 20_000));
  if (mode === "down") return answer(503, { error: "Acme is down" });
  if (req.headers.authorization !== `Bearer ${KEY}`) return answer(401, { error: "unknown API key" });
  const data = body ? JSON.parse(body) : {};
  if (path === "/v1/account") return answer(200, { name: "Demo account" });
  if (path === "/v1/shops") { if (req.method === "DELETE") shops.delete(url.searchParams.get("name")); else shops.add(String(data.name)); return answer(200, {}); }
  // What a parcel costs: dearer abroad and for every kilo; express only within Portugal and Spain; nothing to Antarctica.
  if (path === "/v1/rates" && req.method === "POST") {
    const kilos = Math.max(1, Math.ceil((Number(data.grams) || 0) / 1000)), near = ["PT", "ES"].includes(data.country);
    return answer(200, { rates: data.country === "AQ" ? [] : [{ service: "standard", title: "Standard", days: near ? "2 to 4 days" : "4 to 8 days", cents: (near ? 390 : 890) + kilos * 100 }, ...(near ? [{ service: "express", title: "Express", days: "The next day", cents: 890 + kilos * 150 }] : [])] });
  }
  if (path === "/v1/shipments" && req.method === "POST") {
    // The same key means the same shipment: a shop that isn't sure it got through can simply ask again.
    const again = byKey.get(req.headers["idempotency-key"]);
    if (again) return answer(200, again);
    const s = { id: `ACME-${next++}`, orderId: String(data.orderId), to: [data.to, data.country].filter(Boolean).join(", "), service: String(data.service ?? ""), grams: Number(data.grams) || 0, step: 0, cancelled: false };
    shipments.set(s.id, s); byKey.set(req.headers["idempotency-key"], s);
    return answer(201, s);
  }
  const s = shipments.get(path.split("/")[3]);
  if (!s) return answer(404, { error: "no such shipment" });
  if (req.method === "DELETE") { s.cancelled = true; return answer(200, s); }
  if (!s.cancelled && s.step < STEPS.length - 1) s.step++;
  return answer(200, { ...s, state: s.cancelled ? "cancelled" : STEPS[s.step] });
}).listen(PORT, "127.0.0.1", () => console.log(`The pretend carrier is at http://localhost:${PORT}`));
