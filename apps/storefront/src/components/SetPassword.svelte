<script lang="ts">
  // Opened from a one-time link the shop gave to the customer: /shop/account/activate/<token> or /reset/<token>.
  import { ApiError, api } from "../scripts/lib.ts";
  const url = `/api/shop/account/links/${location.pathname.split("/").slice(-2).map(encodeURIComponent).join("/")}`;
  let link = $state<{ email: string; rules: string[]; minLength: number } | null>(null), gone = $state(false), error = $state(""), busy = $state(false), password = $state(""), confirm = $state("");
  const show = (e: ApiError) => { if (e.status === 404 || e.status === 410) gone = true; else error = e.message; };
  api("GET", url).then((r) => { link = r; }, show);
  async function save(e: SubmitEvent) {
    e.preventDefault();
    if (password !== confirm) { error = "The two passwords are different."; return; }
    busy = true; error = "";
    try { await api("POST", url, { password }); location.href = "/shop/account"; } catch (x) { show(x as ApiError); busy = false; }
  }
</script>

{#if gone}<h1>This link is no longer valid</h1><p>It has expired or was already used. Please ask the shop for a new link.</p>
{:else if link}
  <h1>Set your password</h1><p class="os-msg">For {link.email}.</p>
  <ul class="os-msg">{#each link.rules as r}<li>{r}</li>{/each}</ul>
  <form class="os-form os-narrowform" onsubmit={save}>
    {#if error}<p class="os-msg os-msg--bad" role="alert">{error}</p>{/if}
    <label class="os-field"><span>New password</span><input type="password" name="password" minlength={link.minLength} maxlength="200" autocomplete="new-password" required bind:value={password} /></label>
    <label class="os-field"><span>Repeat the password</span><input type="password" name="confirm" maxlength="200" autocomplete="new-password" required bind:value={confirm} /></label>
    <button class="os-btn os-btn--solid os-btn--md" disabled={busy}>Save and sign in</button>
  </form>
{:else if error}<h1>Set your password</h1><p class="os-msg os-msg--bad" role="alert">{error}</p>
{:else}<p class="os-msg" role="status">Loading…</p>{/if}
