<script lang="ts">
  import { money } from "../scripts/lib.ts";
  import type { Display } from "../lib/types.ts";
  let { now, list, display }: { now: number; list: number; display: Display } = $props();
</script>

{#if now < list}<span class="os-now">{money(now)}</span>{#if display.showOriginalPrice}&nbsp;<s class="os-was"><span class="os-sr">Original price </span>{money(list)}</s>{/if}{:else}{money(list)}{/if}
