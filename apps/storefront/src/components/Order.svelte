<script lang="ts">
  import { ApiError, api, money } from "../scripts/lib.ts";
  import type { PlacedOrder } from "../lib/types.ts";
  import Slot from "./Slot.svelte";
  import Totals from "./Totals.svelte";
  let o = $state<PlacedOrder | null>(null), failed = $state("");
  api<PlacedOrder>("GET", `/api/shop/orders/${encodeURIComponent(location.pathname.split("/").pop() ?? "")}`).then((r) => { o = r; }, (e: ApiError) => { failed = e.status === 404 ? "There is no such order." : e.message; });
  const STATUS: Record<string, string> = { pending: "Received", paid: "Paid", shipped: "Shipped", cancelled: "Cancelled" };
</script>

{#if failed}<h1>Order</h1><p role="alert">{failed}</p><p><a href="/shop">Go to the shop</a></p>
{:else if !o}<p class="os-msg" role="status">Loading…</p>
{:else}
  <h1>Thank you, {o.name}!</h1>
  <p>Order <b>{o.number}</b> · {STATUS[o.status] ?? o.status}. Payment is arranged separately.</p>
  <div class="os-two">
    <div>
      <ul class="os-items os-items--plain">
        {#each o.lines as l}<li><div class="os-item"><span class="os-item-n">{l.qty} × {l.name}</span>
          {#if l.includes.length}<small>Includes: {l.includes.map((c) => `${c.qty} × ${c.name}`).join(", ")}</small>{/if}
          {#each l.offers as d}<small>{d.label}: −{money(d.cents)}</small>{/each}</div><div class="os-item-p">{money(l.lineCents)}</div></li>{/each}
      </ul>
      <Slot name="order.details" page={{ kind: "order", orderId: o.id }} />
    </div>
    <aside class="os-summary"><h2>Summary</h2><Totals subtotal={o.subtotalCents} discounts={o.discounts} charges={o.charges} total={o.totalCents} />
      {#each o.answers as a}<h3>{a.title}</h3><p class="os-msg os-pre">{a.items.map((i) => i.value).join("\n")}</p>{/each}</aside>
  </div>
{/if}
