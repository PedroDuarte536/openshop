import { Component, effect, inject, input, signal, untracked } from '@angular/core';
import { DatePipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { ApiService, Order } from './api.service';
import { AddonButtons } from './addons/lists';
import { AddonPanels } from './addons/panels';
import { orderStatusLabel, orderTargets } from './order-status';
import { MoneyPipe } from './money';

/** One order: what was bought, by whom, what it cost, and what addons know about it. */
@Component({
  selector: 'app-order',
  imports: [MoneyPipe, DatePipe, RouterLink, AddonButtons, AddonPanels],
  template: `
    <a class="back-link" routerLink="/orders">← Orders</a>
    @if (o(); as o) {
      <header class="page-h"><div><h1>Order {{ o.id.slice(0, 8) }}</h1><p>{{ o.createdAt | date: 'd MMM y, HH:mm' }}</p></div>
        <div class="acts-h"><app-addon-buttons on="order" [ids]="[o.id]" (done)="pressed($event.message)" (failed)="error.set($event)" />
        @if (targets(o).length > 1) {
          <select class="status-sel" [class]="'status-sel ' + o.status" (change)="setStatus(o, $any($event.target).value)" aria-label="Status">@for (s of targets(o); track s.v) { <option [value]="s.v" [selected]="s.v === o.status">{{ s.label }}</option> }</select>
        } @else { <span class="status-sel static" [class]="'status-sel static ' + o.status">{{ label(o.status) }}</span> }</div>
      </header>
      @if (message()) { <p class="ok-msg block" role="status">{{ message() }}</p> }
      @if (error()) { <div class="alert" role="alert">{{ error() }}</div> }
      @if (o.withoutAddons?.length) { <div class="note-box warnbox" role="note"><b>{{ o.withoutAddons!.join(', ') }} didn't answer</b> when this order was placed, so nothing it adds to the checkout is in it: no delivery costs, for example. (Settings → Checkout says to take orders all the same.)</div> }
      <div class="grid2">
        <section class="card"><table class="tbl"><thead><tr><th>Item</th><th class="num">Qty</th><th class="num">Price</th></tr></thead>
          <tbody>@for (l of o.lines; track $index) {
            <tr><td><div class="cell-main">{{ l.name }}</div>@if (l.bundle) { <div class="cell-sub">@for (c of l.bundle.components; track c.productId; let last = $last) { {{ c.qty * l.qty }} × {{ c.name }}{{ last ? '' : ', ' }} }</div> }@for (d of l.discounts ?? []; track d.discountId) { <div class="cell-sub">{{ d.label }}: −{{ d.amount | money }}</div> }</td>
              <td class="num">{{ l.qty }}</td><td class="num">{{ (l.lineTotal ?? l.price * l.qty) | money }}</td></tr> }
            @for (d of o.discounts ?? []; track d.discountId) { @if (d.on !== 'costs') { <tr><td class="cell-sub" colspan="2">{{ d.label }}{{ d.code ? ' (code ' + d.code + ')' : '' }}, already in the prices above</td><td class="num cell-sub">−{{ d.amount | money }}</td></tr> } }
            @for (c of o.charges ?? []; track $index) { <tr><td colspan="2">{{ c.label }}@for (d of c.discounts ?? []; track d.discountId) { <div class="cell-sub">{{ d.label }}{{ d.code ? ' (code ' + d.code + ')' : '' }}: −{{ d.amount | money }}</div> }</td><td class="num">@if (c.listAmount !== undefined) { <s class="was">{{ c.listAmount | money }}</s> }{{ c.amount | money }}</td></tr> }
            <tr><td class="cell-main" colspan="2">Total</td><td class="num cell-main">{{ o.total | money }}</td></tr></tbody></table></section>
        <section class="card pad"><h3>Customer</h3><p><b>{{ o.customer.name }}</b><br>{{ o.customer.email }}@if (o.customer.phone) { <br>{{ o.customer.phone }} }</p><p class="addr-text">{{ o.customer.address }}</p>
          @for (a of o.answers ?? []; track a.addonId + a.step) { <h3 class="mt2">{{ a.title }}</h3>@for (i of a.items; track i.label) { <p class="kept">{{ i.label }}: <b>{{ i.value }}</b></p> } }
          @for (x of o.addons ?? []; track x.addon) { <h3 class="mt2">{{ x.name }}</h3>@for (i of x.items; track i.title) { <p class="kept">{{ i.title }}: <b>{{ i.value }}</b></p> } }</section>
      </div>
      <app-addon-panels on="order" [recordId]="o.id" (changed)="load(o.id)" />
    } @else if (error()) { <div class="alert" role="alert">{{ error() }}</div> }`,
  styles: `.addr-text{white-space:pre-line;margin:0}.kept{margin:0 0 4px}.mt2{margin-top:20px}.grid2{align-items:start}`,
})
export class OrderPage {
  private api = inject(ApiService);
  id = input.required<string>();
  o = signal<Order | null>(null); error = signal(''); message = signal('');
  pressed(message: string) { this.error.set(''); this.message.set(message); this.load(this.id()); }
  targets = (o: Order) => orderTargets(this.api, o); label = orderStatusLabel;
  constructor() { effect(() => { const id = this.id(); untracked(() => this.load(id)); }); }
  load(id: string) { this.api.order(id).subscribe({ next: (o) => this.o.set(o), error: (e) => this.error.set(e.status === 404 ? 'There is no such order.' : 'Could not load the order.') }); }
  setStatus(o: Order, status: string) {
    this.error.set('');
    this.api.setOrderStatus(o.id, status).subscribe({ next: () => this.load(o.id), error: (e) => { this.error.set(e.error?.error ?? 'Could not change the status.'); this.o.set({ ...o }); } });
  }
}
