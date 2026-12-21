<script lang="ts">
  // Offers that don't go together: every possibility with its total. The server preselects the best.
  import { money } from "../scripts/lib.ts";
  import type { Cart } from "../lib/types.ts";
  interface Props { cart: Pick<Cart, "scenarios">; busy: boolean; choose: (key: string) => unknown }
  let { cart, busy, choose }: Props = $props();
</script>

{#if cart.scenarios.length}
  <fieldset disabled={busy}><legend>Choose how to save</legend>
    {#each cart.scenarios as s (s.key)}
      <label><input type="radio" name="os-scenario" value={s.key} checked={s.selected} onchange={() => choose(s.key)} /><span><b>{s.title}</b>: total {money(s.totalCents)} (you save {money(s.savingsCents)}){s.best ? ", best price" : ""}</span></label>
    {/each}
  </fieldset>
{/if}
