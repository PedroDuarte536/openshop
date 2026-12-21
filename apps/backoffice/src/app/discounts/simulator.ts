import { ChangeDetectorRef, Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { MAX_CODES, formatMoney, type Diagnostic, type Reason } from '@openshop/pricing';
import { ApiService, Cost, Customer, ProductSummary, Settings, SimulateResult } from '../api.service';
import { ProductPicker } from '../shared/product-picker';
import { city, costName, fmtLocal } from './ui';
import { MoneyPipe, currency } from '../money';

const REASONS: Record<Reason, string> = {
  applied: 'Applied', paused: 'Paused', archived: 'Archived', not_started: 'Not started yet', expired: 'Ended', audience: 'Not for this customer',
  sign_in_required: 'Needs a signed-in customer', code_missing: 'Needs its code', code_used: 'Code already used', code_not_yours: 'Code belongs to another customer',
  used_up: 'All uses taken', no_cost: 'Not on this order', cost_later: 'Not chosen yet', limit_orders: 'Customer used it the maximum number of times', limit_budget: "Customer's discount budget is used up",
  first_orders_only: 'Only for first orders', no_matching_items: 'No matching items in the cart', min_subtotal: 'Minimum order value not reached',
  min_qty: 'Minimum quantity not reached', declined: 'Saved for later by the shopper', other_scenario: 'Doesn’t go with the offers used',
  better_offer: 'Another offer gives a better price', no_effect: 'Would not change the price',
};

@Component({
  selector: 'app-simulator',
  imports: [MoneyPipe, FormsModule, RouterLink, ProductPicker],
  template: `
    <header class="page-h"><div><a class="back-link" routerLink="/discounts">← Discounts</a><h1>Simulator</h1><p>Try any cart, customer email, code and moment, and see exactly what the checkout would charge and why.</p></div></header>
    <div class="editor">
      <form class="card pad ed-main" (ngSubmit)="run()">
        <h3>Cart</h3>
        @for (row of rows; track $index; let i = $index) {
          <div class="sim-row">
            <span class="inp sim-name">{{ row.name }} <small>{{ row.price | money }}</small></span>
            <input class="inp qty" type="number" min="1" max="99" [name]="'q' + i" [(ngModel)]="row.qty" [attr.aria-label]="'Quantity of ' + row.name">
            <button class="btn sm ghost" type="button" (click)="rows.splice(i, 1)" [attr.aria-label]="'Remove ' + row.name">✕</button>
          </div>
        }
        <app-product-picker [single]="true" placeholder="Add an item: find a product" [params]="{ status: 'visible' }" (picked)="add($event)" />
        @if (tags().length) {
          <h4>Delivery and other costs</h4>
          @for (row of costRows; track $index; let i = $index) {
            <div class="sim-row">
              <select class="inp sim-name" [name]="'ct' + i" [(ngModel)]="row.tag" aria-label="Cost">@for (t of tags(); track t) { <option [value]="t">{{ cost(t) }}</option> }</select>
              <div class="affix"><b>{{ cur() }}</b><input class="inp qty" type="number" min="0" step="0.01" [name]="'ca' + i" [(ngModel)]="row.amount" aria-label="Amount"></div>
              <button class="btn sm ghost" type="button" (click)="costRows.splice(i, 1)" aria-label="Remove this cost">✕</button>
            </div>
          }
          <p><button class="btn sm" type="button" (click)="costRows.push({ tag: tags()[0], amount: 5 })">+ Add a cost</button></p>
        }
        <div class="fgrid">
          @if (canCustomers) {
          <label class="fld"><span>Signed-in customer (optional)</span>
            <select class="inp" name="cust" [(ngModel)]="customerId"><option value="">A guest</option>@for (c of customers(); track c.id) { <option [value]="c.id">{{ c.name }} ({{ c.email }})</option> }</select>
            <small>Their client prices and profiles apply.</small></label>
          }
          <label class="fld"><span>Guest email (optional)</span><input class="inp" name="email" type="email" [(ngModel)]="email" placeholder="Checks per-customer limits" [disabled]="!!customerId"></label>
          <label class="fld"><span>Discount codes (optional)</span><input class="inp code" name="code" [(ngModel)]="code"><small>Several: with a space between them.</small></label>
          <label class="fld"><span>Moment ({{ tzCity() }} time)</span><input class="inp" name="at" type="datetime-local" [(ngModel)]="at"><small>Empty = now</small></label>
        </div>
        <button class="btn primary">Simulate</button>
        @if (error()) { <p class="err" role="alert">{{ error() }}</p> }
      </form>
      <aside class="ed-side">
        @if (res(); as r) {
          <section class="card pad">
            <h3>Total {{ m(r.result.payCents) }}</h3>
            <p class="cell-sub">Products {{ m(r.result.subtotalCents) }} · offers take off {{ m(r.result.discountCents + given()) }} · at {{ fmt(r.atLocal) }}</p>
            <table class="tbl mini"><tbody>
              @for (l of r.result.lines; track l.productId) {
                <tr><td>{{ l.qty }} × {{ l.name }}<div class="cell-sub">{{ l.appliedFrom ? l.appliedFrom.label : 'List price' }}</div></td><td class="num">@if (l.lineCents < l.lineListCents) { <s class="was">{{ m(l.lineListCents) }}</s> }</td><td class="num cell-main">{{ m(l.lineCents) }}</td></tr>
              }
              @for (c of r.result.costs; track $index) { <tr><td>{{ c.label }}</td><td class="num">@if (c.cents < c.listCents) { <s class="was">{{ m(c.listCents) }}</s> }</td><td class="num cell-main">{{ c.cents ? m(c.cents) : 'Free' }}</td></tr> }
            </tbody></table>
            @for (a of r.result.applied; track a.discountId) { <p class="note-box"><b>{{ a.label }}</b> −{{ m(a.cents) }}{{ a.code ? ' (code ' + a.code + ')' : '' }}{{ a.pending ? ' · checked at checkout' : '' }}</p> }
            @if (r.result.scenarios.length) {
              <h4>Combinations the shopper can choose from</h4>
              @for (s of r.result.scenarios; track s.key) { <label class="chk"><input type="radio" name="scenario" [value]="s.key" [checked]="s.selected" (change)="choose(s.key)"> <span><b>{{ s.title }}</b>: {{ m(s.totalCents) }}{{ s.best ? ' (best)' : '' }}</span></label> }
            }
            @for (w of r.result.waiting; track w.discountId) { <p class="cell-sub">{{ w.label }}: {{ w.missingCents ? m(w.missingCents) + ' more needed' : w.minQty ? 'from ' + w.minQty + ' items' : 'once the cost is known' }}</p> }
            @if (r.result.tooMany) { <p class="warn-box">There were too many combinations to compare all of them: this is the best of the most promising ones.</p> }
            @for (c of r.result.choices; track c.discountId) { <p class="cell-sub">{{ c.label }} can be saved for later: total would be {{ m(c.totalIfToggled) }}</p> }
          </section>
          <section class="card pad block">
            <h3>Every offer</h3>
            <table class="tbl mini"><tbody>
              @for (d of r.result.diagnostics; track d.discountId) {
                <tr><td><a [routerLink]="['/discounts', d.discountId]">{{ d.name }}</a></td><td><span class="pill" [class.ok]="d.reason === 'applied'">{{ reason(d.reason) }}</span>@if (d.stoppedBy) { <div class="cell-sub">{{ why(d) }}</div> }</td></tr>
              }
            </tbody></table>
          </section>
        } @else { <section class="card pad"><p class="cell-sub">Build a cart and press Simulate.</p></section> }
      </aside>
    </div>`,
})
export class Simulator {
  private api = inject(ApiService);
  private cdr = inject(ChangeDetectorRef);
  /** Simulating a named, signed-in customer needs "See customers" too. */
  canCustomers = this.api.can('customers.view');
  settings = signal<Settings | null>(null); res = signal<SimulateResult | null>(null); error = signal('');
  rows: { productId: string; qty: number; name: string; price: number }[] = [];
  costRows: { tag: string; amount: number }[] = [];
  email = ''; code = ''; at = ''; scenario = ''; customerId = '';
  cur = currency; costs = signal<Cost[]>([]);
  tags = computed(() => this.costs().filter((c) => !c.joinedTo).flatMap((c) => [c.tag, ...c.options.map((o) => o.tag)]));
  cost = (tag: string) => costName(tag, this.costs());
  given = computed(() => this.res()?.result.costs.reduce((n, c) => n + c.listCents - c.cents, 0) ?? 0);
  /** "Not together with Winter sale: only one of Black Friday or creator". */
  why(d: Diagnostic) {
    const s = d.stoppedBy!, own = 'offerId' in s && s.offerId === d.discountId;
    return `Not with ${s.name}: ${'groupId' in s ? `only one of “${this.res()?.groups[s.groupId] ?? 'a group'}”` : `${own ? 'this offer' : s.name} doesn’t allow it`}`;
  }
  /** Another combination of the same cart. */
  choose(key: string) { this.scenario = key; this.run(true); }
  customers = signal<Customer[]>([]);
  tzCity = computed(() => city(this.settings()?.timezone ?? 'UTC'));
  m = (c: number) => formatMoney(c);
  fmt = fmtLocal;
  reason = (r: Reason) => REASONS[r] ?? r;
  constructor() {
    // Start with the first visible product so there is something to simulate.
    this.api.productSummaries({ status: 'visible', sort: 'name', limit: '1' }).subscribe((r) => { const p = r.items[0]; if (p && !this.rows.length) { this.rows.push({ productId: p.id, qty: 1, name: p.name, price: p.price }); this.cdr.markForCheck(); } });
    this.api.settings().subscribe((s) => this.settings.set(s));
    this.api.costs().subscribe((c) => this.costs.set(c));
    if (this.canCustomers) this.api.customers().subscribe((c) => this.customers.set(c.filter((x) => x.activated)));
  }
  add(p: ProductSummary) {
    const row = this.rows.find((r) => r.productId === p.id);
    if (row) row.qty = Math.min(99, (Number(row.qty) || 0) + 1); else this.rows.push({ productId: p.id, qty: 1, name: p.name, price: p.price });
  }
  run(chosen = false) {
    this.error.set('');
    if (!chosen) this.scenario = '';
    const codes = this.code.split(/[\s,;]+/).filter(Boolean).slice(0, MAX_CODES), costs = this.costRows.filter((c) => c.tag).map((c) => ({ tag: c.tag, cents: Math.round((Number(c.amount) || 0) * 100) }));
    this.api.simulate({
      items: this.rows.filter((r) => r.productId).map((r) => ({ productId: r.productId, qty: Number(r.qty) || 1 })),
      email: this.customerId ? null : this.email.trim() || null, customerId: this.customerId || null, codes, ...(costs.length ? { costs } : {}), at: this.at || null,
      selection: { scenario: this.scenario || null },
    }).subscribe({ next: (r) => this.res.set(r), error: (e) => this.error.set(e.error?.fields?.[0]?.message ?? e.error?.message ?? e.error?.error ?? 'Could not simulate.') });
  }
}
