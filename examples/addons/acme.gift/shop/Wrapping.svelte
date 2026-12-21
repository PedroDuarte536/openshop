<script>
  // What OpenShop gives a step's component: `step` (with the `data` from index.js and the values so far), `submit`, which
  // sends the answers, `busy` while they are being checked, `issues` (what was wrong with them) and `money`.
  let { step, submit, busy, issues, money } = $props();
  let paper = $state(step.values.paper ?? "none"), card = $state(step.values.card ?? "");
  const chosen = $derived(step.data.papers.find((p) => p.id === paper));
  // What is left to pay when the shop has an offer on gift wrapping.
  const cents = $derived(step.fields[0].options.find((o) => o.value === paper)?.nowCents ?? step.data.cents);
</script>

<div class="wrapping">
  <div class="preview" style:background={chosen?.colour ?? "transparent"} class:plain={!chosen}>
    {#if chosen}<i></i><i class="across"></i>{/if}
    {#if card}<p>{card}</p>{/if}
  </div>
  <div class="choices">
    <div class="papers" role="radiogroup" aria-label="Paper">
      <label class:on={paper === "none"}><input type="radio" name="paper" value="none" bind:group={paper} /><span class="none"></span>None</label>
      {#each step.data.papers as p (p.id)}<label class:on={paper === p.id}><input type="radio" name="paper" value={p.id} bind:group={paper} /><span style:background={p.colour}></span>{p.title}</label>{/each}
    </div>
    <label class="card">Text on the card<input maxlength="80" bind:value={card} disabled={!chosen} /></label>
    {#each issues as i}<p role="alert">{i.field} {i.message}</p>{/each}
    <button type="button" class="os-btn os-btn--solid os-btn--md" disabled={busy} onclick={() => submit(chosen ? { paper, ...(card ? { card } : {}) } : { paper: "none" })}>{chosen ? cents ? `Wrap it for ${money(cents)}` : "Wrap it for free" : "Without wrapping"}</button>
  </div>
</div>

<style>
  .wrapping { display: grid; grid-template-columns: 150px 1fr; gap: 24px; align-items: start; }
  .preview { position: relative; display: grid; place-items: center; height: 150px; border-radius: 12px; overflow: hidden; transition: background 0.3s; }
  .plain { border: 2px dashed var(--line); }
  .preview i { position: absolute; inset: 0 calc(50% - 8px); background: rgba(255, 255, 255, 0.55); }
  .preview .across { inset: calc(50% - 8px) 0; }
  .preview p { position: relative; margin: 10px; padding: 6px 10px; background: #fff; color: #222; font-size: 0.8em; border-radius: 4px; overflow-wrap: anywhere; }
  .choices { display: grid; gap: 14px; justify-items: start; }
  .papers { display: flex; flex-wrap: wrap; gap: 10px; }
  .papers label { display: flex; align-items: center; gap: 8px; padding: 6px 12px; border: 1.5px solid var(--line); border-radius: 99px; cursor: pointer; }
  .papers label.on { border-color: var(--primary); }
  .papers input { position: absolute; opacity: 0; }
  .papers span { width: 18px; height: 18px; border-radius: 50%; }
  .papers .none { border: 1.5px dashed var(--muted); }
  .papers label:focus-within { outline: 3px solid color-mix(in srgb, var(--primary) 50%, transparent); }
  .card { display: grid; gap: 4px; width: 100%; font-weight: 600; }
  .card input { font: inherit; font-weight: 400; padding: 0.6em 0.8em; border: 1.5px solid var(--line); border-radius: 8px; background: var(--bg); color: inherit; }
  @media (max-width: 520px) { .wrapping { grid-template-columns: 1fr; } }
</style>
