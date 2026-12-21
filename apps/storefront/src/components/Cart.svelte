<script lang="ts">
  import { api, money, offerNote, showCount, sourceText } from "../scripts/lib.ts";
  import type { Cart } from "../lib/types.ts";
  import Price from "./Price.svelte";
  import Savings from "./Savings.svelte";
  import Slot from "./Slot.svelte";
  import Totals from "./Totals.svelte";

  let cart = $state<Cart | null>(null), failed = $state(""), message = $state(""), itemMessage = $state(""), busy = $state(false);
  async function act(method: string, path: string, body?: unknown) {
    if (busy) return;
    busy = true;
    try { cart = await api<Cart>(method, `/api/shop/cart${path}`, body); message = itemMessage = ""; showCount(cart.count); }
    catch (e) { const text = (e as Error).message; if (!cart) failed = text; else if (path.startsWith("/items")) itemMessage = text; else message = text; }
    busy = false;
  }
  void act("GET", "");
  const lineOf = (id: string) => cart!.lines.find((l) => l.productId === id);
  async function setQty(id: string, value: number) { if (Number.isInteger(value) && value >= 0) await act("PUT", `/items/${id}`, { qty: Math.min(value, 99) }); }
  const blocked = $derived(!!cart?.items.some((i) => i.problem));
</script>

<h1>Your cart</h1>
{#if failed}<p class="os-msg os-msg--bad" role="alert">{failed}</p>
{:else if !cart}<p class="os-msg" role="status">Loading your cart…</p>
{:else if !cart.items.length}
  <p>Your cart is empty.</p><p><a class="os-btn os-btn--solid os-btn--md" href="/shop">Go to the shop</a></p>
{:else}
  <p class="os-msg">{#if cart.account}Signed in as <b>{cart.account.name}</b> ({cart.account.email}). Your customer prices are included.{:else}Have a customer account? <a href="/shop/account?next=/shop/cart">Sign in</a> to get your prices.{/if}</p>
  <div class="os-two" aria-busy={busy}>
    <div>
      {#if itemMessage}<p class="os-msg os-msg--bad" role="alert">{itemMessage}</p>{/if}
      <ul class="os-items">
        {#each cart.items as it (it.productId)}
          {@const l = lineOf(it.productId)}
          <li data-os-line={it.productId}>
            <a class="os-thumb" href={it.href} tabindex="-1" aria-hidden="true">{#if it.image}<img src={it.image} alt="" />{/if}</a>
            <div class="os-item">
              <a class="os-item-n" href={it.href}>{it.name}</a>
              {#if it.includes.length}<small>Includes: {it.includes.map((c) => `${c.qty} × ${c.name}`).join(", ")}</small>{/if}
              {#if l?.appliedFrom}<small>{l.appliedFrom.label} · {sourceText(l.appliedFrom)}</small>{/if}
              {#if l && ((cart.display.showAlternatives && l.offers.length > 1) || (l.offers.length && !l.appliedFrom))}
                <details><summary>{l.offers.length} {l.offers.length === 1 ? "offer applies" : "offers apply"} to this item</summary>
                  <ul>{#each l.offers as o}<li>{o.label}: {money(o.unitCents)} each{o.status === "applied" ? " (applied)" : offerNote(o) ? ` (${offerNote(o)})` : ""}</li>{/each}</ul></details>
              {/if}
              {#if it.problem}<small class="os-msg--bad" role="alert">{it.problem}</small>{/if}
              <div class="os-qtyrow">
                <button type="button" aria-label="One less {it.name}" disabled={busy || it.qty <= 1} onclick={() => setQty(it.productId, it.qty - 1)}>−</button>
                <input type="number" min="1" max="99" aria-label="Quantity of {it.name}" value={it.qty} disabled={busy} onchange={async (e) => { const box = e.currentTarget, v = box.valueAsNumber; if (v >= 1) await setQty(it.productId, v); box.value = String(cart!.items.find((x) => x.productId === it.productId)?.qty ?? it.qty); }} />
                <button type="button" aria-label="One more {it.name}" disabled={busy || it.qty >= Math.min(99, it.max)} onclick={() => setQty(it.productId, it.qty + 1)}>+</button>
                <button type="button" class="os-linkbtn" disabled={busy} onclick={() => act("DELETE", `/items/${it.productId}`)}>Remove</button>
              </div>
            </div>
            <div class="os-item-p" data-os-line-total>{#if l}<Price now={l.lineCents} list={l.lineListCents} display={cart.display} />{/if}</div>
          </li>
        {/each}
      </ul>
      <Slot name="cart.items" page={{ kind: "cart" }} />
      <div class="os-savings"><Savings {cart} {busy} {message} {act} /></div>
    </div>
    <aside class="os-summary">
      <h2>Summary</h2>
      <Totals subtotal={cart.subtotalCents} discounts={cart.applied} total={cart.totalCents} later={cart.costsLater} />
      {#if blocked}<p class="os-msg os-msg--bad">Please change the marked items first.</p><button class="os-btn os-btn--solid os-btn--lg" disabled>Checkout</button>
      {:else}<a class="os-btn os-btn--solid os-btn--lg" href="/shop/checkout">Checkout</a>{/if}
      <a class="os-msg" href="/shop">Continue shopping</a>
      <Slot name="cart.summary" page={{ kind: "cart" }} />
    </aside>
  </div>
{/if}
