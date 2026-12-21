// A visitor of the shop, who uses its API the way the shop's pages do.
import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";

export const HOME = { line1: "1 Road", postcode: "1200-001", city: "Lisbon", country: "PT" };
type Method = "GET" | "POST" | "PUT" | "DELETE";

export function visitor(app: FastifyInstance, session = "") {
  const jar = new Map<string, string>(session ? [[session.split("=")[0], session.slice(session.indexOf("=") + 1)]] : []);
  const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
  const call = async (method: Method, url: string, payload?: unknown) => {
    const r = await app.inject({ method, url, headers: { ...(jar.size ? { cookie: cookie() } : {}) }, ...(payload !== undefined ? { payload: payload as object } : {}) });
    for (const c of ([] as string[]).concat((r.headers["set-cookie"] as string | string[]) ?? [])) { const [pair] = c.split(";"), i = pair.indexOf("="); if (pair.slice(i + 1)) jar.set(pair.slice(0, i), pair.slice(i + 1)); else jar.delete(pair.slice(0, i)); }
    return r;
  };
  const ok = async (method: Method, url: string, payload?: unknown) => { const r = await call(method, url, payload); assert.ok(r.statusCode < 300, `${method} ${url}: ${r.statusCode} ${r.body}`); return r.json(); };
  const v = {
    call, ok, cookie, jar,
    add: (productId: string, qty = 1) => ok("POST", "/api/shop/cart/items", { productId, qty }),
    cart: () => ok("GET", "/api/shop/cart"),
    checkout: () => ok("GET", "/api/shop/checkout"),
    answer: (step: string, values: object) => ok("PUT", `/api/shop/checkout/steps/${step}`, { values }),
    /** Answers the checkout's own steps. Signed-in customers aren't asked for an email. */
    async details(email?: string, name = "Ann") { await v.answer("contact", { name, ...(email ? { email } : {}) }); return v.answer("address", HOME); },
    place: (quote: string) => call("POST", "/api/shop/checkout/order", { quote }),
    /** The whole way: returns the id of the order. */
    async buy(email?: string, name?: string): Promise<string> {
      const co = await v.details(email, name), r = await v.place(co.quote);
      assert.equal(r.statusCode, 201, r.body);
      return r.json().id;
    },
    signIn: (email: string, password: string) => call("POST", "/api/shop/account/login", { email, password }),
  };
  return v;
}
export type Visitor = ReturnType<typeof visitor>;

/** The API behind an account link such as /shop/account/activate/<token>. */
export const linkApi = (path: string) => path.replace("/shop/account/", "/api/shop/account/links/");
