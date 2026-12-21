<script lang="ts">
  import { money } from "../scripts/lib.ts";
  import type { Charge } from "../lib/types.ts";
  /** `subtotal`: null leaves the line out. */
  interface Props { subtotal: number | null; discounts: { label: string; code?: string; cents: number }[]; charges?: Charge[]; total: number; later?: boolean }
  let { subtotal, discounts, charges = [], total, later = false }: Props = $props();
</script>

<dl class="os-totals">
  {#if subtotal !== null && (discounts.length || charges.length)}<div><dt>Products</dt><dd>{money(subtotal)}</dd></div>{/if}
  {#each discounts as d}<div><dt>{d.label}{#if d.code}&nbsp;(code {d.code}){/if}</dt><dd>−{money(d.cents)}</dd></div>{/each}
  {#each charges as c}<div><dt>{c.label}{#each c.offers ?? [] as o}<small>{o.label}{#if o.code}&nbsp;(code {o.code}){/if}</small>{/each}</dt><dd>{#if c.listCents}<s class="os-was"><span class="os-sr">Original price </span>{money(c.listCents)}</s>{" "}{/if}{c.cents ? money(c.cents) : "Free"}</dd></div>{/each}
  <div class="os-total"><dt>Total</dt><dd data-os-total>{money(total)}</dd></div>
</dl>
{#if later}<p class="os-msg">Delivery and other costs are added in the checkout.</p>{/if}
