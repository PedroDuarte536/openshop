import { Component, computed, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { ApiService, Order } from './api.service';
import { ORDER_STATUSES, orderStatusLabel, orderTargets } from './order-status';
import { MoneyPipe } from './money';
import { AddonButtons, AddonFilters, addonColumns, matchesFilters, type AddonFilterValues } from './addons/lists';

@Component({
  selector: 'app-orders',
  imports: [MoneyPipe, DatePipe, RouterLink, AddonButtons, AddonFilters],
  template: `
    <header class="page-h"><div><h1>Orders</h1><p>{{ items().length }} {{ items().length === 1 ? 'order' : 'orders' }} so far</p></div></header>
    @if (hasFilters()) { <div class="toolbar"><app-addon-filters on="order" [values]="filters()" (change)="filter($event)" /></div> }
    @if (chosen().length) {
      <div class="bulkbar" role="region" aria-label="Selected orders"><b>{{ chosen().length }} selected</b>
        <app-addon-buttons on="order" [ids]="chosen()" [small]="true" (done)="pressed($event.message)" (failed)="error.set($event)" />
        <button class="btn sm ghost" (click)="selected.set(empty)">Clear selection</button></div>
    }
    @if (message()) { <p class="ok-msg" role="status">{{ message() }}</p> }
    @if (error()) { <p class="err" role="alert">{{ error() }}</p> }
    <div class="card">
      @if (shown().length) {
        <table class="tbl">
          <thead><tr>@if (hasButtons()) { <th class="w-chk"><input type="checkbox" [checked]="chosen().length === shown().length" (change)="selectAll($any($event.target).checked)" aria-label="Select all orders shown"></th> }<th>Placed</th><th>Customer</th><th>Items</th><th>Discounts</th><th class="num">Total</th>@for (c of columns(); track c.id) { <th [title]="'From the addon ' + c.name">{{ c.title }}</th> }<th>Status</th></tr></thead>
          <tbody>
            @for (o of shown(); track o.id) {
              <tr>
                @if (hasButtons()) { <td class="w-chk"><input type="checkbox" [checked]="selected().has(o.id)" (change)="select(o.id, $any($event.target).checked)" [attr.aria-label]="'Select the order of ' + o.customer.name"></td> }
                <td class="cell-sub">{{ o.createdAt | date: 'd MMM, HH:mm' }}</td>
                <td><a class="cell-main" [routerLink]="['/orders', o.id]">{{ o.customer.name }}</a><div class="cell-sub">{{ o.customer.email }}</div></td>
                <td>@for (l of o.lines; track $index) { <div>{{ l.qty }} × {{ l.name }}@if (l.discounts?.length) { <span class="cell-sub"> · {{ (l.lineTotal ?? 0) | money }}</span> }
                  @if (l.bundle) { <div class="cell-sub includes">@for (c of l.bundle.components; track c.productId) { <span>{{ c.qty * l.qty }} × {{ c.name }}@if (c.sku) { <span class="mono"> {{ c.sku }}</span> }</span> }</div> }</div> }
                  @for (x of others(o); track x.addon) { <div class="cell-sub addon">{{ x.name }}: @for (i of x.items; track i.title; let last = $last) { {{ i.title }} <b>{{ i.value }}</b>{{ last ? '' : ', ' }} }</div> }</td>
                <td>
                  @for (d of o.discounts ?? []; track d.discountId) { <div class="cell-sub"><b>−{{ d.amount | money }}</b> {{ d.label }}@if (d.code) { <span class="mono"> {{ d.code }}</span> }</div> }
                  @empty { <span class="cell-sub">—</span> }
                </td>
                <td class="num cell-main">{{ o.total | money }}@if (o.discountTotal || o.chargesDiscount) { <div class="cell-sub"><s>{{ (o.subtotal ?? 0) + (o.chargesTotal ?? 0) + (o.chargesDiscount ?? 0) | money }}</s></div> }
                  @for (c of o.charges ?? []; track $index) { <div class="cell-sub">incl. {{ c.label }} {{ c.amount | money }}</div> }</td>
                @for (c of columns(); track c.id) { <td>{{ c.text(o) || '—' }}</td> }
                <td>
                  @if (targets(o).length > 1) {
                  <select class="status-sel" [class]="'status-sel ' + o.status" (change)="setStatus(o, $any($event.target).value)" [attr.aria-label]="'Status of order for ' + o.customer.name">
                    @for (s of targets(o); track s.v) { <option [value]="s.v" [selected]="s.v === o.status">{{ s.label }}</option> }
                  </select>
                  } @else { <span class="status-sel static" [class]="'status-sel static ' + o.status">{{ label(o.status) }}</span> }
                </td>
              </tr>
            }
          </tbody>
        </table>
      } @else if (items().length) { <div class="empty-state"><b>No orders match</b><button class="btn" (click)="filters.set({})">Show all orders</button></div>
      } @else { <div class="empty-state"><b>No orders yet</b>Orders appear here as soon as someone checks out.</div> }
    </div>
    <p class="hint">Cancelling an order gives back any offer uses, codes and per-customer allowances it used. A cancelled order that used offers can't be reopened.</p>`,
})
export class Orders {
  private api = inject(ApiService);
  targets = (o: Order) => orderTargets(this.api, o); label = orderStatusLabel; statuses = ORDER_STATUSES;
  items = signal<Order[]>([]); error = signal(''); message = signal('');
  // What addons add: columns, filters, and buttons for the orders someone selects.
  columns = addonColumns(this.api, 'order');
  hasButtons = computed(() => this.api.addonButtons().some((b) => b.on === 'order')); hasFilters = computed(() => this.api.addonLists().some((l) => l.on === 'order' && l.filters.length));
  filters = signal<AddonFilterValues>({}); readonly empty: ReadonlySet<string> = new Set(); selected = signal(this.empty);
  shown = computed(() => this.items().filter((o) => matchesFilters(o.addonValues, this.filters())));
  /** Only what is shown: nobody expects a button to do something to an order that isn't there. */
  chosen = computed(() => this.shown().filter((o) => this.selected().has(o.id)).map((o) => o.id));
  filter(f: { id: string; value: string }) { const { [f.id]: _old, ...rest } = this.filters(); this.filters.set(f.value ? { ...rest, [f.id]: f.value } : rest); }
  select(id: string, on: boolean) { this.selected.update((s) => { const n = new Set(s); if (on) n.add(id); else n.delete(id); return n; }); }
  selectAll(on: boolean) { this.selected.set(on ? new Set(this.shown().map((o) => o.id)) : this.empty); }
  pressed(message: string) { this.error.set(''); this.message.set(message); this.selected.set(this.empty); this.load(); }
  /** Values that have no column of their own. */
  others(o: Order) { const own = new Set(this.columns().map((c) => `${c.name}/${c.title}`)); return (o.addons ?? []).map((x) => ({ ...x, items: x.items.filter((i) => !own.has(`${x.name}/${i.title}`)) })).filter((x) => x.items.length); }
  constructor() { this.load(); }
  load() { this.api.orders().subscribe((o) => this.items.set(o)); }
  setStatus(o: Order, status: string) {
    this.error.set(''); this.message.set('');
    this.api.setOrderStatus(o.id, status).subscribe({ next: () => this.load(), error: (e) => { this.error.set(e.error?.error ?? 'Could not change the status.'); this.load(); } });
  }
}
