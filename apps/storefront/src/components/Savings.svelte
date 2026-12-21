<script lang="ts">
  // What the shopper saves and the choices they have: which offers to use, what to keep for later, discount codes.
  import { codeMessage, money, sourceText, waitingText } from "../scripts/lib.ts";
  import type { Cart } from "../lib/types.ts";
  import Choices from "./Choices.svelte";
  interface Props { cart: Cart; busy: boolean; message: string; act: (method: string, path: string, body?: unknown) => Promise<void> }
  let { cart, busy, message, act }: Props = $props();
  let code = $state("");

  const notes = (a: Cart["applied"][number]) => [
    sourceText(a), a.code ? `code ${a.code}` : "", a.remaining?.amountCents != null ? `${money(a.remaining.amountCents)} left after this order` : "",
    a.remaining?.orders != null ? `${a.remaining.orders} more ${a.remaining.orders === 1 ? "use" : "uses"} after this order` : "", a.pending ? "checked when you place your order" : "",
  ].filter(Boolean).join(", ");
  const decline = (id: string, use: boolean) => { const d = new Set(cart.selection.declined); if (use) d.delete(id); else d.add(id); return act("PUT", "/selection", { declined: [...d] }); };
  async function apply(e: SubmitEvent) { e.preventDefault(); if (code.trim()) { await act("POST", "/codes", { code: code.trim() }); code = ""; } }
</script>

{#if cart.applied.length}
  <fieldset><legend>Your savings: {money(cart.discountCents)}</legend>
    {#each cart.applied as a}<p class="os-msg"><b>{a.label}: −{money(a.cents)}</b> ({notes(a)})</p>{/each}
  </fieldset>
{/if}
<Choices {cart} {busy} choose={(scenario) => act("PUT", "/selection", { scenario })} />
{#if cart.waiting.length}
  <fieldset><legend>For your delivery and other costs</legend>{#each cart.waiting as w (w.discountId)}<p class="os-msg">{waitingText(w)}</p>{/each}</fieldset>
{/if}
{#if cart.choices.length}
  <fieldset disabled={busy}><legend>Limited offers</legend>
    {#each cart.choices as c (c.discountId)}
      <label><input type="checkbox" checked={!c.declined} onchange={(e) => decline(c.discountId, e.currentTarget.checked)} /><span>Use {c.label} on this order <small>(total {c.declined ? "if you use it" : "if you save it for later"}: {money(c.totalIfToggled)})</small></span></label>
    {/each}
  </fieldset>
{/if}
<fieldset disabled={busy}><legend>Discount code</legend>
  <form class="os-codeform" onsubmit={apply}><input name="code" placeholder="Discount code" aria-label="Discount code" autocomplete="off" maxlength="32" bind:value={code} /><button class="os-btn os-btn--soft os-btn--sm">Apply</button></form>
  {#each cart.personalCodes as pc (pc.code)}
    <p class="os-msg"><button type="button" class="os-linkbtn" onclick={() => act("POST", "/codes", { code: pc.code })}>Use your code {pc.code}</button> {pc.label} ({pc.description})</p>
  {/each}
  {#each cart.codes as c (c)}<p class="os-msg">Code {c} added. <button type="button" class="os-linkbtn" onclick={() => act("DELETE", `/codes/${encodeURIComponent(c)}`)}>Remove</button></p>{/each}
  {#each cart.rejectedCodes as r}<p class="os-msg" class:os-msg--bad={!["other_scenario", "better_offer", "same_offer", "cost_later"].includes(r.reason)}>{codeMessage(r)}</p>{/each}
  {#if message}<p class="os-msg os-msg--bad" role="alert">{message}</p>{/if}
</fieldset>
