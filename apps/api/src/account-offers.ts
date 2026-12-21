import { describeEffect, discountState, type Discount } from "@openshop/pricing";
import type { Account } from "./accounts.ts";
import { costTitles } from "./costs.ts";
import { shopperContext, type PricingService } from "./pricing-service.ts";
import { currencySymbol, getSettings } from "./settings.ts";
import { codeUsable } from "./shop-api.ts";
import type { Db, DiscountDoc } from "./types.ts";

/** "Your offers": everything this signed-in customer can use, and what is left of their limited offers. */
export async function accountOffers(db: Db, pricing: PricingService, account: Account) {
  const now = Date.now(), symbol = currencySymbol((await getSettings(db)).currency);
  const discounts = await pricing.candidates();
  const costTitle = await costTitles(db);
  const { ledger } = await shopperContext(db, discounts, account);
  const [products, categories] = await Promise.all([db.products.find({}), db.categories.find({})]);
  const appliesTo = (d: Discount) => {
    const names = (ids: string[], list: { id: string; name: string }[]) => {
      const n = ids.map((id) => list.find((x) => x.id === id)?.name).filter(Boolean) as string[];
      return n.length > 3 ? `${n.slice(0, 3).join(", ")} and ${n.length - 3} more` : n.join(", ");
    };
    const t = d.target;
    return t.type === "all" ? "Everything in the shop" : t.type === "costs" ? t.tags.map(costTitle).join(" and ") : t.type === "products" ? names(t.productIds, products) : names(t.categoryIds, categories);
  };
  const remaining = (d: Discount) => {
    const pc = d.perCustomer, u = ledger?.usage[d.id] ?? { orders: 0, amountCents: 0 };
    return {
      orders: pc.maxOrders != null ? Math.max(0, pc.maxOrders - u.orders) : null,
      amountCents: pc.maxAmountCents != null ? Math.max(0, pc.maxAmountCents - u.amountCents) : null,
      firstOrdersLeft: pc.firstOrders != null ? Math.max(0, pc.firstOrders - (ledger?.identityOrders ?? 0)) : null,
    };
  };
  const forMe = (d: Discount) =>
    (d.audience.type === "customers" && d.audience.customerIds.includes(account.customer.id)) ||
    (d.audience.type === "profiles" && d.audience.profileIds.some((p) => account.profileIds.includes(p))) ||
    (d.audience.type === "everyone" && d.access.requiresSignIn);
  const offers = discounts.filter((d) => d.trigger === "automatic" && forMe(d) && discountState(d, now) === "running").map((d) => {
    const profileId = d.audience.type === "profiles" ? d.audience.profileIds.find((p) => account.profileIds.includes(p)) : undefined;
    return {
      label: d.label, source: d.audience.type === "customers" ? "customer" : d.audience.type === "profiles" ? "profile" : "members",
      sourceLabel: profileId ? account.profileLabels[profileId] : undefined, description: describeEffect(d, symbol), appliesTo: appliesTo(d), endsAt: d.endsAt, remaining: remaining(d),
    };
  });
  const codes = [];
  for (const v of await db.voucherCodes.find({ assignedCustomerId: account.customer.id })) {
    const d = discounts.find((x) => x.id === v.discountId);
    if (d && codeUsable(v, d as unknown as DiscountDoc, account, now)) codes.push({ code: v.id, label: d.label, description: describeEffect(d, symbol), appliesTo: appliesTo(d), endsAt: d.endsAt, remaining: remaining(d) });
  }
  const members = await db.profileMembers.find({ customerId: account.customer.id });
  const profiles = (await db.profiles.find({ id: { $in: account.profileIds } })).map((p) => ({ label: p.publicLabel, validUntil: members.find((m) => m.profileId === p.id)?.validUntil ?? null }));
  return { profiles, offers, codes };
}
