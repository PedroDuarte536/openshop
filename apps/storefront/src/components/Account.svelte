<script lang="ts">
  // Sign in, or the customer's own offers and orders. Accounts are created by the shop: there is no sign-up.
  import { ApiError, api, money, sourceText, until } from "../scripts/lib.ts";
  interface Remaining { orders: number | null; amountCents: number | null; firstOrdersLeft: number | null }
  interface Offer { label: string; source: string; sourceLabel?: string; code?: string; description: string; appliesTo: string; endsAt: string | null; remaining: Remaining }
  interface Account { timezone: string; customer: { name: string; email: string }; profiles: { label: string; validUntil: string | null }[]; offers: Offer[]; codes: Offer[]; orders: { id: string; number: string; createdAt: string; status: string; totalCents: number }[] }

  let account = $state<Account | null>(null), signedOut = $state(false), error = $state(""), busy = $state(false), email = $state(""), password = $state("");
  /** Only pages of this shop, so nobody can be sent somewhere else. */
  const next = (() => { const n = new URLSearchParams(location.search).get("next") ?? ""; return /^\/shop(\/[A-Za-z0-9/_-]*)?$/.test(n) ? n : null; })();
  async function load() {
    try { account = await api<Account>("GET", "/api/shop/account"); signedOut = false; }
    catch (e) { if ((e as ApiError).status === 401) signedOut = true; else error = (e as Error).message; }
  }
  void load();
  async function signIn(e: SubmitEvent) {
    e.preventDefault();
    busy = true; error = "";
    try { await api("POST", "/api/shop/account/login", { email, password }); if (next) { location.href = next; return; } password = ""; await load(); }
    catch (x) { error = (x as Error).message; }
    busy = false;
  }
  async function signOut(everywhere: boolean) { await api("POST", "/api/shop/account/logout", { everywhere }).catch(() => undefined); location.href = "/shop"; }
  const left = (r: Remaining) => [r.amountCents != null ? `${money(r.amountCents)} of discount left` : "", r.orders != null ? `${r.orders} ${r.orders === 1 ? "use" : "uses"} left` : "", r.firstOrdersLeft != null ? (r.firstOrdersLeft > 0 ? "for your next order" : "already used") : ""].filter(Boolean).join(" · ");
  const note = (o: Offer) => [o.code ? `Your code ${o.code}` : sourceText(o), o.appliesTo, left(o.remaining), until(o.endsAt, account!.timezone), o.code ? "Use it from your cart in one click" : "Applied automatically in your cart"].filter(Boolean).join(" · ");
  const STATUS: Record<string, string> = { pending: "Received", paid: "Paid", shipped: "Shipped", cancelled: "Cancelled" };
</script>

{#if signedOut}
  <h1>Sign in</h1>
  <form class="os-form os-narrowform" onsubmit={signIn}>
    {#if error}<p class="os-msg os-msg--bad" role="alert">{error}</p>{/if}
    <label class="os-field"><span>Email</span><input type="email" name="email" autocomplete="username" required bind:value={email} /></label>
    <label class="os-field"><span>Password</span><input type="password" name="password" autocomplete="current-password" required bind:value={password} /></label>
    <button class="os-btn os-btn--solid os-btn--md" disabled={busy}>Sign in</button>
  </form>
  <p class="os-msg">Customer accounts are created by the shop. If you received a link to set your password, open it first.</p>
{:else if account}
  <h1>Hello, {account.customer.name}</h1>
  <p class="os-msg">Signed in as {account.customer.email}. <a href="/shop/cart">Go to your cart</a></p>
  {#if account.profiles.length}<p class="os-msg">You are a member of: <b>{account.profiles.map((p) => `${p.label}${p.validUntil ? ` (${until(p.validUntil, account!.timezone).replace(/^Until/, "until")})` : ""}`).join(", ")}</b></p>{/if}
  <h2>Your offers</h2>
  {#if account.offers.length + account.codes.length}
    <div class="os-offers">{#each [...account.offers, ...account.codes] as o}<p class="os-offer"><b>{o.label}</b><span>{o.description}</span><small>{note(o)}</small></p>{/each}</div>
  {:else}<p class="os-msg">No personal offers right now. Shop-wide offers are shown next to prices.</p>{/if}
  <h2>Your orders</h2>
  {#if account.orders.length}
    <ul class="os-mini">{#each account.orders as o (o.id)}<li><a href="/shop/order/{o.id}">{o.number}</a><span>{new Date(o.createdAt).toLocaleDateString(undefined, { dateStyle: "medium" })} · {STATUS[o.status] ?? o.status}</span><span>{money(o.totalCents)}</span></li>{/each}</ul>
  {:else}<p class="os-msg">No orders yet.</p>{/if}
  <p class="os-codeform"><button type="button" class="os-btn os-btn--soft os-btn--sm" onclick={() => signOut(false)}>Sign out</button><button type="button" class="os-linkbtn" onclick={() => signOut(true)}>Sign out on all devices</button></p>
{:else if error}<h1>Your account</h1><p class="os-msg os-msg--bad" role="alert">{error}</p>
{:else}<p class="os-msg" role="status">Loading…</p>{/if}
