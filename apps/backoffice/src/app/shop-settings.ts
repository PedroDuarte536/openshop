import { Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ApiService, CheckoutSettings, Settings, SettingsChoices } from './api.service';

/** What the shop is called, its money, and its checkout: where it delivers and what addons do there. */
@Component({
  selector: 'app-shop-settings',
  imports: [FormsModule, RouterLink],
  template: `
    <section class="card pad block">
      <h3>Shop</h3>
      <form class="nform" (ngSubmit)="save({ name: name, currency: cur }, 'Saved. Your shop\\'s pages are being updated.', 'shop')">
        <label class="fld"><span>Name</span><input class="inp" name="name" [(ngModel)]="name" maxlength="80" required></label>
        <label class="fld"><span>Currency</span><select class="inp" name="currency" [(ngModel)]="cur">@for (c of choices()?.currencies ?? [{ code: cur, name: cur }]; track c.code) { <option [ngValue]="c.code">{{ c.code }} · {{ c.name }}</option> }</select></label>
        <button class="btn" [disabled]="!name.trim() || (name.trim() === s().name && cur === s().currency)">Save</button>
      </form>
      @if (cur !== s().currency) { <p class="hint">Prices stay the same numbers: {{ s().currencySymbol }}10 becomes 10 {{ cur }}. Nothing is converted.</p> }
      @if (msg().shop) { <p class="ok-msg" role="status">{{ msg().shop }}</p> }
    </section>

    <section class="card pad block">
      <h3>Checkout</h3>
      <div class="fld"><span class="lbl">Countries you deliver to</span>
        <div class="opts"><label class="chk"><input type="radio" name="where" [checked]="!some()" (change)="everywhere()"> Everywhere</label>
          <label class="chk"><input type="radio" name="where" [checked]="some()" (change)="some.set(true)"> Only some</label></div>
        @if (some()) {
          <div class="chips">@for (c of s().checkout.countries; track c) { <span class="chip">{{ countryName(c) }}<button type="button" (click)="countries(s().checkout.countries.length > 1 ? without(c) : [])" [attr.aria-label]="'Remove ' + countryName(c)">✕</button></span> }</div>
          <select class="inp add" aria-label="Add a country" (change)="add($any($event.target))"><option value="">Add a country…</option>@for (c of left(); track c.code) { <option [value]="c.code">{{ c.name }}</option> }</select>
          @if (!s().checkout.countries.length) { <small>Nothing chosen yet: everywhere, until you add a country.</small> }
        }
      </div>
      <h4>Addons in the checkout</h4>
      @for (a of choices()?.checkoutAddons ?? []; track a.id) {
        <div class="inco"><div><a class="cell-main" [routerLink]="['/addons', a.id]">{{ a.name }}</a><div class="cell-sub">{{ parts(a) }}</div></div>
          <label class="fld"><span>If it doesn't answer</span><select class="inp" [ngModel]="s().checkout.unavailable[a.id] ?? 'stop'" (ngModelChange)="unavailable(a.id, $event)">
            <option value="stop">Nobody can order until it does</option><option value="skip">Take orders without it</option></select></label></div>
      } @empty { <p class="hint">None. Addons can add steps and costs, delivery for example.</p> }
      @if (choices()?.checkoutAddons?.length) { <p class="hint">"Take orders without it" means orders without what it adds: without delivery costs, for example. Those orders are marked.</p> }
      @if (msg().checkout) { <p class="ok-msg" role="status">{{ msg().checkout }}</p> }
    </section>
    @if (error()) { <div class="alert" role="alert">{{ error() }}</div> }`,
  styles: `.opts{display:flex;gap:18px;margin-bottom:10px}.add{max-width:320px;margin-top:10px}.lbl{display:block;font-weight:700;margin-bottom:6px}.inco{display:flex;justify-content:space-between;align-items:center;gap:20px;flex-wrap:wrap;padding:12px 0;border-top:1px solid var(--line)}.inco .fld{margin:0;min-width:280px}h4{margin:20px 0 8px}`,
})
export class ShopSettings {
  private api = inject(ApiService);
  s = input.required<Settings>(); changed = output<Settings>();
  choices = signal<SettingsChoices | null>(null); error = signal(''); msg = signal<{ shop?: string; checkout?: string }>({}); some = signal(false);
  name = ''; cur = '';
  left = computed(() => (this.choices()?.countries ?? []).filter((c) => !this.s().checkout.countries.includes(c.code)));

  constructor() {
    effect(() => { const s = this.s(); untracked(() => { this.name = s.name; this.cur = s.currency; if (s.checkout.countries.length) this.some.set(true); }); });
    this.api.settingsChoices().subscribe({ next: (c) => this.choices.set(c), error: () => this.error.set('Could not load the choices.') });
  }
  countryName = (code: string) => this.choices()?.countries.find((c) => c.code === code)?.name ?? code;
  parts(a: SettingsChoices['checkoutAddons'][number]) {
    const steps = a.steps.map((s) => `"${s.title}"${s.replaces ? ` instead of ${s.replaces === 'address' ? 'the delivery address' : 'the contact details'}` : ''}`);
    return [steps.length ? `Step${steps.length > 1 ? 's' : ''}: ${steps.join(', ')}` : '', a.charges.length ? `Adds to the total: ${a.charges.map((c) => c.title).join(', ')}` : ''].filter(Boolean).join(' · ');
  }
  save(patch: { name?: string; currency?: string; checkout?: Partial<CheckoutSettings> }, said: string, where: 'shop' | 'checkout') {
    this.error.set(''); this.msg.set({});
    this.api.updateSettings(patch).subscribe({ next: (s) => { this.msg.set({ [where]: said }); this.changed.emit(s); }, error: (e) => this.error.set(e.error?.fields?.[0]?.message ?? e.error?.error ?? 'Could not save.') });
  }
  countries(list: string[]) { this.save({ checkout: { countries: list } }, list.length ? 'Saved.' : 'Saved: you deliver everywhere.', 'checkout'); }
  everywhere() { this.some.set(false); if (this.s().checkout.countries.length) this.countries([]); }
  without = (code: string) => this.s().checkout.countries.filter((c) => c !== code);
  add(el: HTMLSelectElement) { if (el.value) this.countries([...this.s().checkout.countries, el.value]); el.value = ''; }
  unavailable(id: string, v: 'stop' | 'skip') { this.save({ checkout: { unavailable: { ...this.s().checkout.unavailable, [id]: v } } }, 'Saved.', 'checkout'); }
}
