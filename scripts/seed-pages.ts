// The demo shop's name, look and front page, from the "Ceramics shop" template. Safe to run again.
//
//   API=http://localhost:3000 ADMIN_EMAIL=… ADMIN_PASSWORD=… node scripts/seed-pages.ts
import { PAGE_TEMPLATES } from "../packages/renderer/src/index.ts";

const API = process.env.API ?? "http://localhost:3000";
let token = "";
async function call(method: string, path: string, body?: unknown): Promise<any> {
  const r = await fetch(API + path, { method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`);
  return r.json();
}
token = (await call("POST", "/api/auth/login", { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD })).token;
const t = PAGE_TEMPLATES.find((x) => x.key === "ceramics")!;
if ((await call("GET", "/api/pages")).some((p: { slug: string }) => p.slug === "home")) console.log("There is a front page already.");
else {
  await call("PATCH", "/api/settings", { name: "Maison Dune", currency: "EUR" });
  await call("PUT", "/api/look", { theme: t.theme });
  await call("POST", "/api/pages", { slug: "home", title: "Maison Dune, ceramics made by hand", nodes: t.build() });
  console.log("Front page created.");
}
