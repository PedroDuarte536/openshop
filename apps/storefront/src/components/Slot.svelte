<script lang="ts">
  // A place inside an interactive page where addons' blocks appear by themselves.
  import { startBlock } from "../scripts/blocks.ts";
  interface Props { name: string; page: { kind: string } & Record<string, unknown> }
  let { name, page }: Props = $props();
  const all: Record<string, { block: string; settings: Record<string, unknown> }[]> = JSON.parse(document.getElementById("os-live")?.dataset.osSlots ?? "{}");
  const list = all[name] ?? [];
</script>

{#each list as b (b.block)}<div class="os-block" {@attach (el: HTMLElement) => startBlock(el, b.block, { settings: b.settings, page })}></div>{/each}
