// What an addon can read and change in the shop, each with the capability the owner saw. Changes go through the same
// rules as the backoffice and are recorded in the history under the addon's name.
import type { AddonManifest } from "@openshop/addons";
import type { Collection, Doc } from "@openshop/db";
import { audit } from "../audit.ts";
import { CatalogueError } from "../catalogue/model.ts";
import { updateProduct } from "../catalogue/service.ts";
import { CONFIG } from "../config.ts";
import { OrderError, setOrderStatus } from "../orders.ts";
import type { Db, Order } from "../types.ts";
import { checkFilter, checkFind, isAddonField } from "./storage.ts";
import { refuse } from "./types.ts";

type Cap = NonNullable<NonNullable<AddonManifest["capabilities"]>["data"]>[number];
const MAX = CONFIG.addons.runtime.maxShopFindLimit;
/** Never given to an addon, whatever it may read. */
const PRIVATE = new Set(["passwordHash", "sessionVersion", "identityId"]);
/** What shoppers answered in the steps of other addons is theirs alone. */
const clean = (d: Doc | null, m: AddonManifest) => d && Object.fromEntries(Object.entries(d).filter(([k]) => !PRIVATE.has(k) && !isAddonField(k)).map(([k, v]) => [k, k === "answers" && Array.isArray(v) ? v.filter((a) => a.addonId === m.id) : v]));
const idOf = (v: unknown) => { if (typeof v !== "string" || !v || v.length > 200) throw refuse("The id must be a text", "invalid"); return v; };

export function createShopAccess(db: Db) {
  const need = (m: AddonManifest, cap: Cap) => { if (!m.capabilities?.data?.includes(cap)) throw refuse(`The manifest doesn't ask for "${cap}" (capabilities.data)`, "forbidden"); };
  const by = (m: AddonManifest) => `addon:${m.id}`;
  const reading = (cap: Cap, col: () => Collection<never>) => ({
    get: async (m: AddonManifest, id: unknown) => { need(m, cap); return clean((await col().get(idOf(id))) as Doc | null, m); },
    find: async (m: AddonManifest, f: unknown, o: unknown) => {
      need(m, cap);
      const filter = checkFilter(f), opts = checkFind(o, MAX);
      for (const k of [...Object.keys(filter), ...Object.keys(opts.sort ?? {})]) if (PRIVATE.has(k.split(".")[0]) || isAddonField(k)) throw refuse(`Filters can't use "${k}"`, "forbidden");
      return ((await col().find(filter, opts)) as Doc[]).map((d) => clean(d, m));
    },
  });
  return {
    orders: {
      ...reading("orders.read", () => db.orders as unknown as Collection<never>),
      setStatus: async (m: AddonManifest, id: unknown, status: unknown) => {
        need(m, "orders.write");
        if (!["pending", "paid", "shipped", "cancelled"].includes(status as string)) throw refuse("The status must be pending, paid, shipped or cancelled", "invalid");
        const before = await db.orders.get(idOf(id));
        if (!before) return null;
        try {
          const o = await setOrderStatus(db, before.id, status as Order["status"], by(m));
          if (o && o.status !== before.status) await audit(db, by(m), "status", "order", before.id, { status: before.status }, { status: o.status });
          return clean(o, m);
        } catch (e) { if (e instanceof OrderError) throw refuse(e.message, e.code ?? "refused"); throw e; }
      },
    },
    products: {
      ...reading("products.read", () => db.products as unknown as Collection<never>),
      update: async (m: AddonManifest, id: unknown, patch: unknown) => {
        need(m, "products.write");
        if (!(await db.products.get(idOf(id)))) return null;
        try { return clean(await updateProduct({ db, user: by(m) }, idOf(id), patch as never), m); }
        catch (e) { if (e instanceof CatalogueError) throw refuse([e.message, ...(e.fields ?? []).map((f) => `${f.field}: ${f.message}`)].join(" "), e.code ?? "refused"); throw e; }
      },
    },
    customers: {
      ...reading("customers.read", () => db.customers as unknown as Collection<never>),
      update: async (m: AddonManifest, id: unknown, patch: unknown) => {
        need(m, "customers.write");
        const p = (patch ?? {}) as Record<string, unknown>, set: { name?: string; address?: string } = {};
        for (const [k, v] of Object.entries(p)) {
          if (!["name", "address"].includes(k) || typeof v !== "string" || v.length > 1000 || (k === "name" && !v.trim())) throw refuse("Only name and address can be changed, to a text", "invalid");
          set[k as "name" | "address"] = v.trim();
        }
        const before = await db.customers.get(idOf(id));
        if (!before) return null;
        const c = await db.customers.update(before.id, set);
        await audit(db, by(m), "update", "customer", before.id, { name: before.name, address: before.address }, set);
        return clean(c, m);
      },
    },
  };
}
export type ShopAccess = ReturnType<typeof createShopAccess>;
