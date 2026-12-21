<script>
  // Drawn in advance as plain text (pages are finished files: "now" is only known in the browser), then counts down.
  let { settings } = $props();
  let left = $state(null);
  $effect(() => {
    const tick = () => { const now = new Date(), end = new Date(now); end.setHours(settings.hour, 0, 0, 0); left = end > now ? Math.ceil((end - now) / 60_000) : 0; };
    tick();
    const t = setInterval(tick, 15_000);
    return () => clearInterval(t);
  });
  const words = $derived(left === null ? `before ${settings.hour}:00` : `within ${left >= 60 ? `${Math.floor(left / 60)} h ` : ""}${left % 60} min`);
</script>

<p class="countdown">{#if left === 0}Order now, {settings.text.replace("today", "tomorrow")}.{:else}Order <b>{words}</b>, {settings.text}.{/if}</p>

<style>
  .countdown { margin: 0; padding: 0.7em 1em; border-radius: var(--radius); background: color-mix(in srgb, var(--accent) 18%, var(--bg)); }
</style>
