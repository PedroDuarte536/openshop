<script>
  let { page, shop } = $props();
  let t = $state(null);
  // Right after ordering, the shipment is only just being made.
  async function load(tries) { try { t = await shop.call("track", { orderId: page.orderId }); } catch { return; } if (!t && tries) setTimeout(() => load(tries - 1), 1500); }
  $effect(() => { if (page.orderId) void load(4); });
  const day = (iso) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "long" });
</script>

{#if t && t.state !== "cancelled"}
  <div class="track">
    {#if t.pickup}
      <p><b>{t.state === "collected" ? `Picked up on ${day(t.sentAt)}` : t.title}</b></p>
      {#if t.place && t.state === "open"}<p>{t.place.address}{t.place.hours ? `, ${t.place.hours}` : ""}</p>{/if}
    {:else if t.state === "sent"}
      <p><b>Sent on {day(t.sentAt)}</b>, {t.title}</p>
      {#if t.trackingUrl}<p><a href={t.trackingUrl} target="_blank" rel="noopener noreferrer">Follow parcel {t.tracking}</a></p>{:else if t.tracking}<p>Tracking number {t.tracking}</p>{/if}
    {:else}<p><b>We are packing your order.</b> {t.title}</p>{/if}
  </div>
{/if}

<style>
  .track { margin-top: 22px; padding: 16px 18px; border-radius: var(--radius); background: var(--surface); }
  p { margin: 0; }
  p + p { margin-top: 6px; }
</style>
