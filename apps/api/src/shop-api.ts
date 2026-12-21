import { createHash, randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { MAX_CODES, describeEffect, discountState, normalizeCode } from "@openshop/pricing";
import type { Cart as CartView, CartItem, Checkout as CheckoutView, PlacedOrder } from "@openshop/storefront/types";
import { cartId } from "./cart.ts";
import { costTitles, costsNow } from "./costs.ts";
import { FailureLimiter, RateLimiter } from "./limiter.ts";
import { stockDemand } from "./catalogue/bundles.ts";
import { visible } from "./catalogue/product-page.ts";
import { shopSearchJson, shopSuggest } from "./catalogue/shop-search.ts";
import type { Params } from "./catalogue/search/params.ts";
import { currencySymbol, getSettings } from "./settings.ts";
import { chargesAfter, priceItems, publicResult, shopperPricing, unitPrice, type CartQuote, type PricingService } from "./pricing-service.ts";
import { recordChoiceShown } from "./insights.ts";
import { addressLines, publicCharges, type Checkout, type CheckoutInput, type Evaluated } from "./checkout/checkout.ts";
import { OrderError } from "./orders.ts";
import { accountOffers } from "./account-offers.ts";
import type { Account, Accounts } from "./accounts.ts";
import type { Addons } from "./addons/service.ts";
import { AddonError } from "./addons/types.ts";
import type { Cart, Db, DiscountDoc, Order, Product, VoucherCode } from "./types.ts";
import type { Site } from "./site/site.ts";
import { CONFIG } from "./config.ts";

// The public JSON API the shop's pages use for everything that is personal or changes all the time: prices, the cart,
// the checkout, orders. Answers depend on the cart cookie and the customer's session, so they are never kept. It only
// understands JSON: another site can't send that with a visitor's cookies without asking the browser first, which the
// server never allows.

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const PRIVATE = "private, no-store";
const CART_SECONDS = 30 * 24 * 3600;

/** Can this shopper use the offer behind a code right now (ignoring cart conditions)? */
export function codeUsable(v: VoucherCode | null, d: DiscountDoc | null, account: Account | null, now = Date.now()): boolean {
  if (!v || !d || d.trigger !== "code") return false;
  if (discountState({ ...d, usedCount: Number(d.usedCount) || 0 }, now) !== "running") return false;
  if (v.kind === "single" && v.usedCount > 0) return false;
  if (v.assignedCustomerId && v.assignedCustomerId !== account?.customer.id) return false;
  if (d.access?.requiresSignIn && !account) return false;
  if (d.audience?.type === "customers" && !(account && d.audience.customerIds.includes(account.customer.id))) return false;
  if (d.audience?.type === "everyone" && account && d.audience.exceptProfileIds?.some((p) => account.profileIds.includes(p))) return false;
  if (d.audience?.type === "profiles" && !(account && d.audience.profileIds.some((p) => account.profileIds.includes(p)))) return false;
  return true;
}

const qtyProp = { type: "integer", minimum: 1, maximum: CONFIG.orders.maxQty } as const, idProp = { type: "string", pattern: ID.source } as const;
const valuesProp = { type: "object", maxProperties: 40 } as const;
const codesProp = { type: "array", maxItems: MAX_CODES, items: { type: "string", maxLength: 64 } } as const;
const selectionProp = { type: "object", additionalProperties: false, properties: { /* "automatic", "code", or the key of one of the scenarios. */ scenario: { type: ["string", "null"], maxLength: 40 }, declined: { type: "array", maxItems: 20, items: { type: "string", maxLength: 64 } } } } as const;
const body = (properties: object, required: string[] = []) => ({ schema: { body: { type: "object", additionalProperties: false, required, properties } } });
/** An order from another system: everything at once, without a cart. */
const orderBody = body({
  items: { type: "array", minItems: 1, maxItems: CONFIG.orders.maxLines, items: { type: "object", required: ["productId", "qty"], additionalProperties: false, properties: { productId: { type: "string" }, qty: { type: "integer" } } } },
  customer: { type: "object", required: ["name", "email"], additionalProperties: false, properties: { name: { type: "string", minLength: 1, maxLength: 200 }, email: { type: "string", format: "email" }, phone: { type: "string", maxLength: 40 }, address: { type: "string", minLength: 1, maxLength: 1000 } } },
  delivery: valuesProp, answers: { type: "object", maxProperties: 50, additionalProperties: valuesProp },
  codes: codesProp, quote: { type: "string", maxLength: 40 }, selection: selectionProp,
}, ["items", "customer"]);

interface Deps { db: Db; pricing: PricingService; accounts: Accounts; checkout: Checkout; site: Site; addons: Pick<Addons, "shopAction"> }
export function registerShopApi(app: FastifyInstance, { db, pricing, accounts, checkout, site, addons }: Deps) {
  const limiter = new FailureLimiter(CONFIG.discounts.codeMaxFailures, CONFIG.discounts.codeWindowMs);
  const loadCart = async (req: FastifyRequest): Promise<Cart | null> => { const id = cartId(req); return id ? db.carts.get(id) : null; };
  const visitor = (req: FastifyRequest) => Promise.all([loadCart(req), accounts.account(req)]);
  const priv = (reply: FastifyReply) => reply.header("cache-control", PRIVATE);
  const failed = (reply: FastifyReply, e: unknown, more: object = {}) => { if (e instanceof OrderError) return reply.code(e.status).send({ error: e.message, ...(e.code ? { code: e.code } : {}), ...(e.details ? { details: e.details } : {}), ...more }); throw e; };

  const tooMany = (reply: FastifyReply) => reply.code(429).send({ error: "That was a lot at once. Please wait a moment and try again." });

  // ---------------------------------------------------------------- prices and search
  // For products on a page: the listed price, this shopper's price, where it comes from, and how many are left.
  app.get<{ Querystring: { ids?: string } }>("/api/shop/prices", async (req, reply) => {
    const ids = [...new Set(String(req.query.ids ?? "").split(",").map((s) => s.trim()).filter((s) => ID.test(s)))].slice(0, 100);
    const { timezone, display } = await getSettings(db);
    const [cart, account] = await visitor(req);
    const sp = await shopperPricing(db, pricing, cart, account);
    const products = ids.length ? await db.products.find({ id: { $in: ids }, active: true }) : [];
    const now = Date.now(), left = await stockOf(products);
    return priv(reply).send({ timezone, display, signedIn: !!account, items: products.map((p) => ({ ...unitPrice(sp, p, now), available: left(p) })) });
  });
  /** How many of each can be sold right now (bundles: as many as their contents allow). */
  async function stockOf(products: Product[]): Promise<(p: Product) => number> {
    const inside = [...new Set(products.flatMap((p) => (p.type === "bundle" ? p.bundle?.components.map((c) => c.productId) ?? [] : [])))];
    const comps = new Map((inside.length ? await db.products.find({ id: { $in: inside } }) : []).map((p) => [p.id, p]));
    return (p) => (p.type === "bundle" && p.bundle ? Math.max(0, Math.min(...p.bundle.components.map((c) => Math.floor((comps.get(c.productId)?.stock ?? 0) / c.qty)))) : Math.max(0, p.stock));
  }

  // Shop search by the visitor's own prices (owner decision S-2a): only for price sorting and filtering. Personal, so
  // never kept; anything else is the same for everyone and may be kept briefly.
  const searches = new RateLimiter(CONFIG.search.rateBurst, CONFIG.search.ratePerSecond);
  app.get<{ Querystring: Params }>("/api/shop/search", async (req, reply) => {
    if (!searches.take(req.ip)) return reply.code(429).send({ error: "Too many searches. Please wait a moment." });
    const [cart, account] = await visitor(req);
    const r = await shopSearchJson(db, pricing, req.query, { cart, account });
    if (r.personal) priv(reply).header("vary", "Cookie"); else reply.header("cache-control", "public, max-age=60");
    return r.body;
  });

  // Suggestions while typing in a search box: public data only, the same for everyone, rate limited on their own
  // (typing sends a few requests per second).
  const suggestions = new RateLimiter(CONFIG.search.suggest.rateBurst, CONFIG.search.suggest.ratePerSecond);
  app.get<{ Querystring: { q?: string } }>("/api/shop/suggest", async (req, reply) => {
    if (!suggestions.take(req.ip)) return reply.code(429).send({ error: "Too many searches. Please wait a moment." });
    return reply.header("cache-control", "public, max-age=60").send(await shopSuggest(db, req.query.q));
  });

  // ---------------------------------------------------------------- addons' own parts of the shop
  // A block asks its addon's code something (storefront.actions in the manifest).
  const asks = new RateLimiter(CONFIG.addons.runtime.shopRateBurst, CONFIG.addons.runtime.shopRatePerSecond), secret = randomUUID();
  app.post<{ Params: { addon: string; action: string } }>("/api/shop/addons/:addon/:action", body({ input: {} }, ["input"]), async (req, reply) => {
    priv(reply);
    if (!asks.take(req.ip)) return tooMany(reply);
    const input = (req.body as { input: unknown }).input, account = await accounts.account(req);
    if (JSON.stringify(input ?? null).length > 10_000) return reply.code(413).send({ error: "That is too much at once." });
    const key = createHash("sha256").update([secret, req.params.addon, new Date().toISOString().slice(0, 10), account?.customer.id ?? req.ip].join("\0")).digest("base64url").slice(0, 22);
    try { return { value: await addons.shopAction(req.params.addon, req.params.action, input, { key, signedIn: !!account, customer: account ? { id: account.customer.id, name: account.customer.name, email: account.customer.email } : null }) }; }
    catch (e) { if (e instanceof AddonError) return reply.code(e.status).send({ error: e.message }); throw e; }
  });

  // ---------------------------------------------------------------- the cart
  /** Unused personal codes for running offers, for one-click use in the cart. */
  const personalCodes = async (account: Account | null) => {
    if (!account) return [];
    const out: { code: string; label: string; description: string }[] = [], symbol = currencySymbol((await getSettings(db)).currency);
    for (const v of await db.voucherCodes.find({ assignedCustomerId: account.customer.id })) {
      const d = await db.discounts.get(v.discountId);
      if (d && codeUsable(v, d, account)) out.push({ code: v.id, label: d.label, description: describeEffect(d, symbol) });
    }
    return out;
  };

  /** What is in the cart, and what can't be ordered like this (two bundles can need the same product). */
  async function itemsOf(items: Cart["items"]): Promise<CartItem[]> {
    const products = new Map((items.length ? await db.products.find({ id: { $in: items.map((i) => i.productId) } }) : []).map((p) => [p.id, p]));
    const rows = items.map((i) => ({ product: products.get(i.productId), qty: i.qty, productId: i.productId }));
    const ok = rows.filter((r): r is typeof r & { product: Product } => visible(r.product)), demand = stockDemand(ok);
    const stock = new Map((demand.size ? await db.products.find({ id: { $in: [...demand.keys()] } }) : []).map((p) => [p.id, p]));
    const left = await stockOf(ok.map((r) => r.product));
    return rows.map(({ product: p, qty, productId }) => {
      const can = visible(p) ? left(p) : 0, needs = visible(p) ? [...stockDemand([{ product: p, qty }]).keys()] : [];
      const problem = !visible(p) ? "This isn't available any more. Please remove it." : can < qty ? (can ? `Only ${can} left.` : "Sold out. Please remove it.")
        : needs.some((id) => (stock.get(id)?.stock ?? 0) < demand.get(id)!) ? `There isn't enough ${needs.map((id) => stock.get(id)).find((s) => s && s.stock < demand.get(s.id)!)?.name ?? "stock"} for everything in your cart.` : null;
      return { productId, name: p?.name ?? "Product", href: `/shop/product/${productId}`, image: p?.images?.[0] ?? null, qty, max: Math.min(can, CONFIG.orders.maxQty), includes: p?.type === "bundle" && p.bundle ? p.bundle.components.map((c) => ({ name: stock.get(c.productId)?.name ?? "Product", qty: c.qty })) : [], problem };
    });
  }
  const cartView = async (cart: Cart | null, account: Account | null, quoted?: CartQuote): Promise<CartView> => {
    const { timezone, display } = await getSettings(db);
    const q = quoted ?? (await priceItems(db, pricing, { items: cart?.items ?? [], codes: cart?.codes, selection: cart?.selection ?? null, account, openTags: (await costsNow(db)).map((c) => c.tag) }));
    if (cart && q.result.scenarios.length) await recordChoiceShown(db, cart.id, q.result).catch(() => undefined);
    const { rejectedCodes, ...result } = publicResult(q.result), title = rejectedCodes.some((c) => c.tags) ? await costTitles(db) : null;
    return {
      count: countOf(cart), items: await itemsOf(cart?.items ?? []), timezone, display, codes: cart?.codes ?? [], selection: cart?.selection ?? { scenario: null, declined: [] },
      account: account ? { name: account.customer.name, email: account.customer.email } : null,
      personalCodes: (await personalCodes(account)).filter((c) => !(cart?.codes ?? []).includes(c.code)), costsLater: await checkout.any(),
      rejectedCodes: rejectedCodes.map(({ tags, ...c }) => ({ ...c, ...(tags ? { for: tags.map((t) => title!(t).toLowerCase()).join(" and ") } : {}) })),
      ...(result as unknown as Omit<CartView, "count" | "items" | "timezone" | "display" | "codes" | "selection" | "account" | "personalCodes" | "costsLater" | "rejectedCodes">),
    };
  };
  const countOf = (cart: Cart | null) => (cart?.items ?? []).reduce((n, i) => n + i.qty, 0);
  /** Changes the cart, and keeps it (and its cookie) for another month. */
  const save = async (reply: FastifyReply, cart: Cart, patch: Partial<Cart>): Promise<Cart> => {
    reply.header("set-cookie", `cart=${cart.id}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${CART_SECONDS}`);
    return (await db.carts.update(cart.id, { ...patch, updatedAt: new Date().toISOString() })) ?? cart;
  };
  const setItem = async (req: FastifyRequest, reply: FastifyReply, productId: string, qtyOf: (had: number) => number) => {
    priv(reply);
    const [found, account] = await visitor(req);
    const items = [...(found?.items ?? [])], line = items.findIndex((i) => i.productId === productId), had = line >= 0 ? items[line].qty : 0, qty = Math.min(qtyOf(had), CONFIG.orders.maxQty);
    if (qty > had) {
      const p = await db.products.get(productId);
      if (!visible(p ?? undefined)) return reply.code(409).send({ error: "This product isn't available." });
      const can = (await stockOf([p!]))(p!);
      if (can < qty) return reply.code(409).send({ error: can ? `Only ${can} left${had ? `, and ${had} ${had === 1 ? "is" : "are"} in your cart` : ""}.` : "This product is sold out." });
      if (line < 0 && items.length >= CONFIG.orders.maxLines) return reply.code(409).send({ error: `A cart can have at most ${CONFIG.orders.maxLines} different products.` });
    }
    if (line >= 0) items[line] = { productId, qty }; else items.push({ productId, qty });
    const cart = found ?? (await db.carts.insert({ id: randomUUID(), items: [], busyUntil: 0 }));
    return cartView(await save(reply, cart, { items: items.filter((i) => i.qty > 0), placed: null }), account);
  };

  app.get("/api/shop/cart", async (req, reply) => { const [cart, account] = await visitor(req); return priv(reply).send(await cartView(cart, account)); });
  app.get("/api/shop/cart/count", async (req, reply) => priv(reply).send({ count: countOf(await loadCart(req)) }));
  app.post("/api/shop/cart/items", body({ productId: idProp, qty: qtyProp }, ["productId"]), async (req, reply) => { const b = req.body as { productId: string; qty?: number }; return setItem(req, reply, b.productId, (had) => had + (b.qty ?? 1)); });
  app.put<{ Params: { id: string } }>("/api/shop/cart/items/:id", body({ qty: { ...qtyProp, minimum: 0 } }, ["qty"]), async (req, reply) => setItem(req, reply, req.params.id, () => (req.body as { qty: number }).qty));
  app.delete<{ Params: { id: string } }>("/api/shop/cart/items/:id", async (req, reply) => {
    const [cart, account] = await visitor(req);
    return priv(reply).send(await cartView(cart && (await save(reply, cart, { items: cart.items.filter((i) => i.productId !== req.params.id) })), account));
  });

  app.post("/api/shop/cart/codes", body({ code: { type: "string", maxLength: 64 } }, ["code"]), async (req, reply) => {
    priv(reply);
    const [cart, account] = await visitor(req);
    const keys = [`ip:${req.ip}`, ...(cart ? [`cart:${cart.id}`] : [])];
    if (limiter.blocked(keys)) return reply.code(429).send({ error: "Too many attempts. Please wait a few minutes and try again." });
    if (!cart || !cart.items.length) return reply.code(400).send({ error: "Add something to your cart first." });
    const code = normalizeCode((req.body as { code: string }).code);
    const v = code ? await db.voucherCodes.get(code) : null;
    const d = v ? await db.discounts.get(v.discountId) : null;
    // Every reason a code can't be used gives the same answer, so codes can't be probed.
    if (!codeUsable(v, d, account)) {
      limiter.fail(keys);
      return reply.code(400).send({ error: "This code isn't valid." });
    }
    const had = (cart.codes ?? []).filter((c) => c !== code);
    if (had.length >= MAX_CODES) return reply.code(409).send({ error: `A cart can have at most ${MAX_CODES} codes. Remove one first.` });
    return cartView(await save(reply, cart, { codes: had.length < (cart.codes ?? []).length ? cart.codes! : [...had, code!], selection: { scenario: null, declined: cart.selection?.declined ?? [] } }), account);
  });
  app.delete<{ Params: { code: string } }>("/api/shop/cart/codes/:code", async (req, reply) => {
    priv(reply);
    const [cart, account] = await visitor(req);
    return cartView(cart && (await save(reply, cart, { codes: (cart.codes ?? []).filter((c) => c !== normalizeCode(req.params.code)), selection: { scenario: null, declined: cart.selection?.declined ?? [] } })), account);
  });
  app.put("/api/shop/cart/selection", body(selectionProp.properties), async (req, reply) => {
    priv(reply);
    const [cart, account] = await visitor(req);
    if (!cart) return reply.code(400).send({ error: "Your cart is empty." });
    const b = req.body as { scenario?: string | null; declined?: string[] };
    return cartView(await save(reply, cart, { selection: { scenario: b.scenario !== undefined ? b.scenario : cart.selection?.scenario ?? null, declined: b.declined ?? cart.selection?.declined ?? [] } }), account);
  });

  // ---------------------------------------------------------------- the checkout
  const inputOf = (cart: Cart | null, account: Account | null): CheckoutInput => ({ items: cart?.items ?? [], codes: cart?.codes, selection: cart?.selection ?? null, answers: cart?.answers ?? {}, account });
  const checkoutView = async (cart: Cart | null, account: Account | null, evaluated?: Evaluated): Promise<CheckoutView> => {
    const e = evaluated ?? (await checkout.evaluate(inputOf(cart, account))), view = await cartView(cart, account, e.q), stuck = view.items.find((i) => i.problem);
    return { ...view, steps: e.steps, charges: publicCharges(chargesAfter(e.charges, e.q.result)), payCents: e.payCents, quote: e.quote, ready: e.ready && !stuck, problem: stuck ? `${stuck.name}: ${stuck.problem} Please change your cart.` : e.problem };
  };
  // An answer can cost an addon's carrier a request, and an email shows which offers someone used before.
  const answers = new RateLimiter(CONFIG.checkout.rateBurst, CONFIG.checkout.ratePerSecond);

  app.get("/api/shop/checkout", async (req, reply) => {
    if (!answers.take(req.ip)) return tooMany(reply);
    const [cart, account] = await visitor(req);
    return priv(reply).send(await checkoutView(cart, account));
  });
  app.put<{ Params: { step: string } }>("/api/shop/checkout/steps/:step", body({ values: valuesProp }, ["values"]), async (req, reply) => {
    priv(reply);
    if (!answers.take(req.ip)) return tooMany(reply);
    const [cart, account] = await visitor(req);
    if (!cart?.items.length) return reply.code(409).send({ error: "Your cart is empty." });
    try {
      const r = await checkout.answer(inputOf(cart, account), req.params.step, (req.body as { values: object }).values);
      if (r.issues.length) return reply.code(422).send({ error: "Please check the marked fields.", fields: r.issues });
      return await checkoutView(await save(reply, cart, { answers: r.answers }), account);
    } catch (e) { return failed(reply, e, { checkout: await checkoutView(cart, account) }); }
  });
  app.post("/api/shop/checkout/order", body({ quote: { type: "string", maxLength: 40 } }, ["quote"]), async (req, reply) => {
    priv(reply);
    const [cart, account] = await visitor(req), { quote } = req.body as { quote: string };
    // The answer to the first request got lost, or someone clicked twice: it is the same order.
    if (cart?.placed && !cart.items.length && cart.placed.quote === quote) return { id: cart.placed.orderId };
    if (!cart?.items.length) return reply.code(409).send({ error: "Your cart is empty." });
    const now = Date.now();
    if (cart.busyUntil === undefined) await db.carts.update(cart.id, { busyUntil: 0 });
    if (!(await db.carts.updateWhere(cart.id, { busyUntil: { $lt: now } }, { set: { busyUntil: now + CONFIG.checkout.placeMs } }))) return reply.code(409).send({ error: "Your order is already being placed. Please wait a moment.", code: "busy" });
    try {
      const order = await checkout.place(inputOf(cart, account), quote, cart.id);
      await save(reply, cart, { items: [], codes: [], selection: null, answers: null, placed: { orderId: order.id, quote }, busyUntil: 0 });
      void ordered(order);
      return reply.code(201).send({ id: order.id });
    } catch (e) {
      await db.carts.update(cart.id, { busyUntil: 0 });
      return failed(reply, e, { checkout: await checkoutView(await db.carts.get(cart.id), account) });
    }
  });
  const ordered = (o: Order) => site.stockChanged(o.lines.flatMap((l) => [l.productId, ...(l.bundle?.components.map((c) => c.productId) ?? [])])).catch((e) => console.error("stock not passed on to the shop's pages", e));

  // For other systems: everything in one request, without a cart. The same steps have to be answered.
  const imported = new RateLimiter(CONFIG.checkout.orderRateBurst, CONFIG.checkout.orderRatePerSecond);
  app.post("/api/shop/orders", orderBody, async (req, reply) => {
    // Each one can cost an addon's carrier a request.
    if (!imported.take(req.ip) && (await checkout.any())) return tooMany(reply);
    const b = req.body as { items: Cart["items"]; customer: { name: string; email: string; phone?: string; address?: string }; delivery?: Record<string, unknown>; answers?: Record<string, Record<string, unknown>>; codes?: string[]; quote?: string; selection?: { scenario?: string | null; declined?: string[] } };
    const account = await accounts.account(req), { name, email, phone, address } = b.customer;
    const input: CheckoutInput = {
      items: b.items, codes: b.codes, selection: b.selection ? { scenario: b.selection.scenario ?? null, declined: b.selection.declined ?? [] } : null, account, unseen: true, ...(address ? { addressText: address } : {}),
      answers: { ...b.answers, contact: { name, ...(account ? {} : { email }), ...(phone ? { phone } : {}) }, ...(b.delivery ? { address: b.delivery } : {}) },
    };
    try { const o = await checkout.place(input, b.quote ?? null, null); void ordered(o); return reply.code(201).send(withoutPrivate(o)); }
    catch (e) {
      if (!(e instanceof OrderError) || e.code !== "checkout_incomplete") return failed(reply, e);
      return failed(reply, e, { steps: (await checkout.evaluate(input)).steps.filter((s) => !s.done) });
    }
  });
  const withoutPrivate = ({ withoutAddons: _w, ...o }: Order) => o;

  // Whoever has the address of an order may see it (its id can't be guessed).
  app.get<{ Params: { id: string } }>("/api/shop/orders/:id", async (req, reply) => {
    const o = ID.test(req.params.id) ? await db.orders.get(req.params.id) : null;
    return o ? priv(reply).send(placedOrder(o)) : priv(reply).code(404).send({ error: "There is no such order." });
  });

  // ---------------------------------------------------------------- the customer's account
  // Everything this signed-in customer can use, what is left of their limited offers, and their orders.
  app.get("/api/shop/account", async (req, reply) => {
    priv(reply);
    const account = await accounts.account(req);
    if (!account) return reply.code(401).send({ error: "Please sign in." });
    const { timezone } = await getSettings(db);
    const [offers, orders] = await Promise.all([accountOffers(db, pricing, account), db.orders.find({ customerId: account.customer.id }, { sort: { createdAt: -1 }, limit: 50 })]);
    return { timezone, customer: { name: account.customer.name, email: account.customer.email }, ...offers, orders: orders.map((o) => ({ id: o.id, number: o.id.slice(0, 8), createdAt: o.createdAt, status: o.status, totalCents: Math.round(o.total * 100) })) };
  });
}

/** An order as its customer sees it. */
export function placedOrder(o: Order): PlacedOrder {
  const c = (n: number) => Math.round(n * 100);
  return {
    id: o.id, number: o.id.slice(0, 8), status: o.status, createdAt: o.createdAt, name: o.customer.name,
    lines: o.lines.map((l) => ({ name: l.name, qty: l.qty, listCents: c(l.listPrice ?? l.price), lineCents: c(l.lineTotal ?? l.price * l.qty), includes: l.bundle?.components.map((x) => ({ name: x.name, qty: x.qty })) ?? [], offers: (l.discounts ?? []).map((d) => ({ label: d.label, cents: c(d.amount) })) })),
    discounts: (o.discounts ?? []).filter((d) => d.on !== "costs").map((d) => ({ label: d.label, ...(d.code ? { code: d.code } : {}), cents: c(d.amount) })), charges: publicCharges(o.charges ?? []),
    subtotalCents: c(o.subtotal ?? o.total), totalCents: c(o.total),
    answers: [{ title: "Delivery address", items: [{ label: "Address", value: o.delivery ? addressLines(o.delivery).join("\n") : o.customer.address }] }, ...(o.answers ?? []).map((a) => ({ title: a.title, items: a.items }))].filter((a) => a.items.some((i) => i.value)),
  };
}
