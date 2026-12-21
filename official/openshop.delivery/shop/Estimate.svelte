<script>
  // On product pages: what delivery of one piece costs. The country is remembered in the visitor's browser.
  let { page, shop } = $props();
  let e = $state(null), country = $state("");
  const names = new Intl.DisplayNames(["en"], { type: "region" }), KEY = "openshop-delivery-country";
  async function load(wanted) {
    try { e = await shop.call("estimate", { productId: page.product.id, country: wanted }); country = e?.country ?? ""; } catch { e = null; }
  }
  $effect(() => { if (!page.product) return; let saved; try { saved = localStorage.getItem(KEY); } catch { /* storage can be switched off */ } void load(saved ?? undefined); });
  function pick(c) { try { localStorage.setItem(KEY, c); } catch { /* the same */ } void load(c); }
</script>

{#if e}
  <div class="delivery">
    {#if e.pickupOnly}<p><b>Only to pick up</b></p>
    {:else if e.ways.length}
      <p>Delivery to {#if e.countries.length > 1}<select aria-label="Country" value={country} onchange={(x) => pick(x.currentTarget.value)}>{#each e.countries as c}<option value={c}>{names.of(c)}</option>{/each}</select>{:else}{names.of(country)}{/if}</p>
      <ul>{#each e.ways as w}<li><span>{w.title}{w.days ? `, ${w.days}` : ""}</span><span>{w.cents ? shop.money(w.cents) : "Free"}</span></li>{/each}</ul>
    {/if}
    {#each e.places as p}<p class="place">Or pick it up: {p.name}, {p.address}{p.hours ? ` (${p.hours})` : ""}</p>{/each}
  </div>
{/if}

<style>
  .delivery { margin-top: 16px; padding: 14px 16px; border: 1.5px solid var(--line); border-radius: var(--radius); font-size: 0.92em; }
  p { margin: 0; }
  select { font: inherit; font-weight: 600; color: inherit; border: 0; border-bottom: 1.5px solid var(--line); background: transparent; max-width: 100%; }
  ul { list-style: none; margin: 8px 0 0; padding: 0; display: grid; gap: 4px; }
  li { display: flex; justify-content: space-between; gap: 16px; }
  .place { margin-top: 8px; color: var(--muted); }
</style>
