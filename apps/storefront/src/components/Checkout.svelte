<script lang="ts">
  // The checkout, step by step. The server decides which steps there are, what each asks and what everything costs,
  // and says so again after every answer.
  import { tick } from "svelte";
  import { ApiError, api, codeMessage, money, showCount, waitingText } from "../scripts/lib.ts";
  import { stepComponents } from "../addons/steps.ts";
  import type { Checkout, FieldIssue, Values } from "../lib/types.ts";
  import Choices from "./Choices.svelte";
  import Slot from "./Slot.svelte";
  import StepForm from "./StepForm.svelte";
  import Totals from "./Totals.svelte";

  let co = $state<Checkout | null>(null), failed = $state(""), busy = $state(false), notice = $state(""), error = $state("");
  let issues = $state<FieldIssue[]>([]);
  /** A step the shopper opened again; otherwise the first one that isn't done. */
  let opened = $state<string | null>(null);
  const current = $derived(opened ?? co?.steps.find((s) => !s.done)?.id ?? "review");
  /** Steps after the first open one aren't finished yet, even if they ask nothing so far. */
  const finished = $derived.by(() => { const i = co?.steps.findIndex((s) => !s.done) ?? -1; return i < 0 ? co?.steps.length ?? 0 : i; });

  async function run(fn: () => Promise<void>) {
    if (busy) return;
    busy = true; error = ""; issues = [];
    try { await fn(); }
    catch (e) {
      const a = e as ApiError;
      error = a.message;
      if (a.body?.fields) { issues = a.body.fields; error = ""; }
      if (a.body?.checkout) { co = a.body.checkout; opened = null; }
      if (!co) failed = a.message;
    }
    busy = false;
  }
  void run(async () => { co = await api<Checkout>("GET", "/api/shop/checkout"); });

  const answer = (id: string, values: Values) => run(async () => {
    const before = co!.payCents;
    co = await api<Checkout>("PUT", `/api/shop/checkout/steps/${encodeURIComponent(id)}`, { values });
    opened = null;
    notice = co.payCents !== before && co.steps.every((s) => s.done) ? `Your total is now ${money(co.payCents)}.` : "";
    await tick();
    document.getElementById(`step-${current}`)?.focus();
  });
  /** Which offers to use is kept with the cart. With delivery and the rest known, another choice can be the best one. */
  const choose = (scenario: string) => run(async () => { await api("PUT", "/api/shop/cart/selection", { scenario }); co = await api<Checkout>("GET", "/api/shop/checkout"); notice = `Your total is now ${money(co.payCents)}.`; });
  const place = () => run(async () => {
    const r = await api<{ id: string }>("POST", "/api/shop/checkout/order", { quote: co!.quote });
    showCount(0);
    location.href = `/shop/order/${r.id}`;
    await new Promise(() => undefined); // stays busy until the page is gone
  });
</script>

<h1>Checkout</h1>
{#if failed}<p class="os-msg os-msg--bad" role="alert">{failed}</p><p><a href="/shop/cart">Back to your cart</a></p>
{:else if !co}<p class="os-msg" role="status">Loading…</p>
{:else if !co.items.length}<p>Your cart is empty.</p><p><a class="os-btn os-btn--solid os-btn--md" href="/shop">Go to the shop</a></p>
{:else}
  <div class="os-two" aria-busy={busy}>
    <ol class="os-steps">
      {#each co.steps as s, i (s.id)}
        {@const done = s.done && i < finished && current !== s.id}
        <li class:is-open={current === s.id} class:is-done={done} data-os-step={s.id}>
          <div class="os-step-h"><h2 id="step-{s.id}" tabindex="-1"><span class="os-step-n" aria-hidden="true">{done ? "✓" : i + 1}</span>{s.title}</h2>
            {#if done && s.fields.length + Number(s.component)}<button type="button" class="os-linkbtn" disabled={busy} onclick={() => { opened = s.id; issues = []; error = ""; }}>Change<span class="os-sr"> {s.title}</span></button>{/if}</div>
          {#if current === s.id}
            {#if s.id === "contact" && !co.account}<p class="os-msg">Have a customer account? <a href="/shop/account?next=/shop/checkout">Sign in</a> to get your prices.</p>{/if}
            {#if s.text}<p class="os-msg os-pre">{s.text}</p>{/if}
            {#if s.error}<p class="os-msg os-msg--bad" role="alert">{s.error}</p>{/if}
            {#if s.component && stepComponents[s.id]}
              {#await stepComponents[s.id]() then c}{#key s}<c.default step={s} checkout={co} {issues} {busy} submit={(v: Values) => answer(s.id, v)} {money} />{/key}{/await}
            {:else if s.fields.length}{#key s}<StepForm step={s} {issues} {busy} submit={(v) => answer(s.id, v)} />{/key}{/if}
            {#if error}<p class="os-msg os-msg--bad" role="alert">{error}</p>{/if}
          {:else if done && s.summary.length}
            <p class="os-msg os-pre">{s.summary.map((x) => x.value).join("\n")}</p>
          {/if}
        </li>
      {/each}
      <li class:is-open={current === "review"} data-os-step="review">
        <div class="os-step-h"><h2 id="step-review" tabindex="-1"><span class="os-step-n" aria-hidden="true">{co.steps.length + 1}</span>Place your order</h2></div>
        {#if current === "review"}
          {#if co.problem}<p class="os-msg os-msg--bad" role="alert">{co.problem}</p>{/if}
          {#if error}<p class="os-msg os-msg--bad" role="alert">{error}</p>{/if}
          <p class="os-msg">Payment is arranged separately.</p>
          <button type="button" class="os-btn os-btn--solid os-btn--lg" disabled={busy || !co.ready} onclick={place}>{busy ? "One moment…" : `Place order for ${money(co.payCents)}`}</button>
        {/if}
      </li>
    </ol>
    <aside class="os-summary">
      <h2>Your order</h2>
      <ul class="os-mini">{#each co.items as it (it.productId)}<li><span>{it.qty} × {it.name}</span><span>{money(co.lines.find((l) => l.productId === it.productId)?.lineListCents ?? 0)}</span></li>{/each}</ul>
      <Totals subtotal={co.items.length > 1 ? co.subtotalCents : null} discounts={co.applied.filter((a) => a.on === "products")} charges={co.charges} total={co.payCents} />
      {#if co.scenarios.length}<div class="os-savings"><Choices cart={co} {busy} {choose} /></div>{/if}
      {#each co.waiting.filter((w) => w.missingCents || w.minQty) as w (w.discountId)}<p class="os-msg">{waitingText(w)}</p>{/each}
      {#each co.rejectedCodes.filter((c) => c.reason !== "cost_later") as c (c.code)}<p class="os-msg">{codeMessage(c)}</p>{/each}
      <p class="os-sr" aria-live="polite">{notice}</p>
      <a class="os-msg" href="/shop/cart">Change your cart or use a discount code</a>
      <Slot name="checkout.summary" page={{ kind: "checkout" }} />
    </aside>
  </div>
{/if}
