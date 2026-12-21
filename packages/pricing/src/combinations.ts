// Which offers can be on one order. Two offers go together when both allow the other's kind and no group ("only one of
// these") has both. A combination is a set of offers that all go together and that nothing could be added to.

import { discountState, forCosts, kindOf, type Discount, type DiscountData } from "./model.ts";

/** More than this aren't compared for one cart, so that it never gets slow. */
export const MAX_COMBINATIONS = 256;
/** Codes in one cart. */
export const MAX_CODES = 5;

export type Rules = { id: string } & Pick<DiscountData, "target" | "trigger" | "together" | "groupIds">;
export type Clash = { groupId: string } | { offerId: string };

/** Why two offers can't be on the same order: a group has both, or one of them doesn't allow the other. Null: they can. */
export function clash(a: Rules, b: Rules): Clash | null {
  const groupId = a.groupIds.find((g) => b.groupIds.includes(g));
  if (groupId) return { groupId };
  return !a.together[kindOf(b)] ? { offerId: a.id } : !b.together[kindOf(a)] ? { offerId: b.id } : null;
}

/**
 * Every combination of these offers, as lists of indexes (maximal cliques, Bron-Kerbosch with a pivot). Stops after `max`;
 * the ones with the first offers come first.
 */
export function combinations(offers: Rules[], max = MAX_COMBINATIONS): { sets: number[][]; complete: boolean } {
  const n = offers.length, goes: Set<number>[] = offers.map(() => new Set());
  let clashes = 0;
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (clash(offers[i], offers[j])) clashes++; else { goes[i].add(j); goes[j].add(i); }
  if (!clashes) return { sets: [offers.map((_, i) => i)], complete: true };
  const sets: number[][] = [];
  let complete = true;
  const grow = (chosen: number[], open: number[], done: number[]): void => {
    if (!open.length && !done.length) { if (sets.length < max) sets.push([...chosen].sort((a, b) => a - b)); else complete = false; return; }
    let pivot = -1, most = -1;
    for (const v of [...open, ...done]) { const k = open.reduce((s, x) => s + (goes[v].has(x) ? 1 : 0), 0); if (k > most) { most = k; pivot = v; } }
    let left = open;
    const seen = [...done];
    for (const v of open.filter((x) => !goes[pivot].has(x))) {
      if (!complete) return;
      grow([...chosen, v], left.filter((x) => goes[v].has(x)), seen.filter((x) => goes[v].has(x)));
      left = left.filter((x) => x !== v);
      seen.push(v);
    }
  };
  grow([], offers.map((_, i) => i), []);
  return { sets, complete };
}

/**
 * How many combinations one cart could have at worst with these offers, up to `max` + 1. Counts what can come together:
 * offers that run at the same time as `at`, at most as many codes as a cart takes, and the prices of one customer.
 */
export function worstCase(discounts: Discount[], at: Pick<DiscountData, "startsAt" | "endsAt"> | null, now: number, max = MAX_COMBINATIONS): number {
  const from = at ? Math.max(now, Date.parse(at.startsAt)) : now, to = at?.endsAt ? Date.parse(at.endsAt) : Infinity;
  const live = discounts.filter((d) => ["running", "scheduled"].includes(discountState(d, now)) && Date.parse(d.startsAt) < to && (!d.endsAt || Date.parse(d.endsAt) > from));
  const count = (list: Discount[]) => { const r = combinations(list, max); return r.complete ? r.sets.length : max + 1; };
  // The customer with the most prices of their own stands for all of them.
  const own = new Map<string, Discount[]>();
  for (const d of live) if (d.trigger === "automatic" && d.audience.type === "customers") for (const c of d.audience.customerIds) own.set(c, [...(own.get(c) ?? []), d]);
  const most = [...own.values()].sort((a, b) => b.length - a.length)[0] ?? [];
  const list = live.filter((d) => d.trigger === "automatic" && (d.audience.type !== "customers" || most.includes(d)));
  // Codes with the same rules are worth the same here: a few of each are enough to try.
  const same = new Map<string, number>();
  let codes = live.filter((d) => d.trigger === "code" && (() => { const k = JSON.stringify([forCosts(d), d.together, [...d.groupIds].sort()]), had = same.get(k) ?? 0; same.set(k, had + 1); return had < MAX_CODES; })());
  let best = count(list);
  for (let i = 0; i < MAX_CODES && codes.length && best <= max; i++) {
    const tried = codes.slice(0, 40).map((c) => ({ c, n: count([...list, c]) })).sort((a, b) => b.n - a.n)[0];
    if (tried.n <= best) break;
    best = tried.n; list.push(tried.c); codes = codes.filter((c) => c !== tried.c);
  }
  return best;
}
