<script lang="ts">
  // The form of a checkout step, drawn from what its fields are.
  import { untrack } from "svelte";
  import { money } from "../scripts/lib.ts";
  import type { Field, FieldIssue, Step, Values } from "../lib/types.ts";
  interface Props { step: Step; issues: FieldIssue[]; busy: boolean; submit: (values: Values) => void; button?: string }
  let { step, issues, busy, submit, button = "Continue" }: Props = $props();

  const first = (f: Field) => untrack(() => step.values[f.key]) ?? f.default ?? (f.type === "choices" ? [] : f.type === "boolean" ? false : "");
  let values = $state<Record<string, any>>(Object.fromEntries(untrack(() => step.fields).map((f) => [f.key, first(f)])));
  const issue = (key: string) => issues.find((i) => i.field === key)?.message;
  /** A few choices, or choices with a price, are easier to see than to open (unless the browser can fill them in). */
  const cards = (f: Field) => (f.options!.length <= 4 && !f.autocomplete) || f.options!.some((o) => o.help || o.cents !== undefined);
  function send(e: SubmitEvent) {
    e.preventDefault();
    submit(Object.fromEntries(step.fields.map((f) => { const v = $state.snapshot(values[f.key]); return [f.key, v === undefined || v === null || (typeof v === "number" && Number.isNaN(v)) ? "" : v]; })));
  }
</script>

<form class="os-form" onsubmit={send} novalidate>
  {#each step.fields as f (f.key)}
    {@const id = `f-${step.id.replace(/\W/g, "-")}-${f.key}`}
    {#if f.type === "boolean"}
      <label class="os-check"><input type="checkbox" bind:checked={values[f.key]} aria-describedby={issue(f.key) ? `${id}-i` : undefined} /><span>{f.title}{#if f.help}<small>{f.help}</small>{/if}</span></label>
    {:else if f.type === "choices" || (f.type === "choice" && cards(f))}
      <fieldset class="os-cards"><legend>{f.title}{#if !f.required}{" "}<small>(optional)</small>{/if}</legend>
        {#if f.help}<small>{f.help}</small>{/if}
        {#each f.options! as o (o.value)}
          <label class="os-card">
            {#if f.type === "choice"}<input type="radio" name={id} value={o.value} bind:group={values[f.key]} />{:else}<input type="checkbox" value={o.value} bind:group={values[f.key]} />{/if}
            <span><b>{o.label}</b>{#if o.help}<small>{o.help}</small>{/if}</span>{#if o.cents !== undefined}<span class="os-card-p">{#if o.nowCents !== undefined}<s class="os-was"><span class="os-sr">Original price </span>{money(o.cents)}</s>{" "}{/if}{(o.nowCents ?? o.cents) ? money(o.nowCents ?? o.cents) : "Free"}</span>{/if}
          </label>
        {/each}
      </fieldset>
    {:else}
      <label class="os-field" for={id}><span>{f.title}{#if !f.required}{" "}<small>(optional)</small>{/if}</span>
        {#if f.type === "choice"}
          <select {id} bind:value={values[f.key]} autocomplete={f.autocomplete as any}><option value="">Please choose</option>{#each f.options! as o (o.value)}<option value={o.value}>{o.label}</option>{/each}</select>
        {:else if f.type === "multiline"}
          <textarea {id} rows="3" maxlength={f.maxLength} bind:value={values[f.key]}></textarea>
        {:else if f.type === "number" || f.type === "integer"}
          <input {id} type="number" min={f.min} max={f.max} step={f.type === "integer" ? 1 : "any"} bind:value={values[f.key]} />
        {:else}
          <input {id} type={f.type === "email" ? "email" : f.type === "url" ? "url" : "text"} maxlength={f.maxLength} autocomplete={f.autocomplete as any} bind:value={values[f.key]} aria-invalid={!!issue(f.key)} aria-describedby={issue(f.key) ? `${id}-i` : undefined} />
        {/if}
        {#if f.help}<small>{f.help}</small>{/if}
      </label>
    {/if}
    {#if issue(f.key)}<p class="os-msg os-msg--bad" id="{id}-i">{f.title} {issue(f.key)}</p>{/if}
  {/each}
  <button class="os-btn os-btn--solid os-btn--md" disabled={busy}>{busy ? "One moment…" : button}</button>
</form>
