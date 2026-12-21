import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { ApiService, Customer } from '../api.service';
import { AddonButtons, AddonFilters, addonColumns, matchesFilters, type AddonFilterValues } from '../addons/lists';

@Component({
  selector: 'app-customers',
  imports: [FormsModule, RouterLink, AddonButtons, AddonFilters],
  template: `
    <header class="page-h">
      <div><h1>Customers</h1><p>Everyone who ordered, and the customers you invited to an account</p></div>
      @if (manage) { <button class="btn primary" (click)="open.set(!open())">{{ open() ? 'Close' : '+ New customer' }}</button> }
    </header>
    @if (open()) {
      <div class="card pad block-b">
        <form class="nform" (ngSubmit)="create()">
          <label class="fld req"><span>Email</span><input class="inp" name="email" type="email" [(ngModel)]="email" required></label>
          <label class="fld req"><span>Name</span><input class="inp" name="name" [(ngModel)]="name" required></label>
          <label class="fld"><span>Address</span><input class="inp" name="address" [(ngModel)]="address"></label>
          <button class="btn primary">Create customer</button>
        </form>
        <p class="hint">Then create an activation link on their page and send it to them. Accounts are only created by you.</p>
        @if (error()) { <p class="err" role="alert">{{ error() }}</p> }
      </div>
    }
    <div class="toolbar">
      <input class="inp search" type="search" placeholder="Search by name or email" [ngModel]="q()" (ngModelChange)="q.set($event)" aria-label="Search customers">
      <select class="inp" [ngModel]="acc()" (ngModelChange)="acc.set($event)" aria-label="Filter by account">
        <option value="">All customers</option><option value="yes">With an account</option><option value="no">Without an account</option>
      </select>
      <app-addon-filters on="customer" [values]="filters()" (change)="filter($event)" />
    </div>
    @if (chosen().length) {
      <div class="bulkbar" role="region" aria-label="Selected customers"><b>{{ chosen().length }} selected</b>
        <app-addon-buttons on="customer" [ids]="chosen()" [small]="true" (done)="pressed($event.message)" (failed)="failed.set($event)" />
        <button class="btn sm ghost" (click)="selected.set(empty)">Clear selection</button></div>
    }
    @if (message()) { <p class="ok-msg" role="status">{{ message() }}</p> }
    @if (failed()) { <p class="err" role="alert">{{ failed() }}</p> }
    <div class="card">
      @if (shown().length) {
        <table class="tbl">
          <thead><tr>@if (hasButtons()) { <th class="w-chk"><input type="checkbox" [checked]="chosen().length === shown().length" (change)="selectAll($any($event.target).checked)" aria-label="Select all customers shown"></th> }<th>Customer</th><th>Account</th><th>Profiles</th>@for (c of columns(); track c.id) { <th [title]="'From the addon ' + c.name">{{ c.title }}</th> }<th></th></tr></thead>
          <tbody>
            @for (c of shown(); track c.id) {
              <tr>
                @if (hasButtons()) { <td class="w-chk"><input type="checkbox" [checked]="selected().has(c.id)" (change)="select(c.id, $any($event.target).checked)" [attr.aria-label]="'Select ' + c.name"></td> }
                <td><a class="cell-main link" [routerLink]="['/customers', c.id]">{{ c.name }}</a><div class="cell-sub">{{ c.email }}</div></td>
                <td><span class="pill" [class.ok]="c.activated">{{ c.activated ? 'Active' : 'No account' }}</span></td>
                <td>@for (p of c.profiles ?? []; track p.id) { <span class="tag">{{ p.name }}</span> } @empty { <span class="cell-sub">—</span> }</td>
                @for (x of columns(); track x.id) { <td>{{ x.text(c) || '—' }}</td> }
                <td><div class="acts"><a class="btn sm" [routerLink]="['/customers', c.id]">Open</a></div></td>
              </tr>
            }
          </tbody>
        </table>
      } @else { <div class="empty-state"><b>No customers match</b>Customers appear when they order, or when you create them.</div> }
    </div>`,
})
export class Customers {
  private api = inject(ApiService);
  manage = this.api.can('customers.manage');
  private router = inject(Router);
  items = signal<Customer[]>([]); q = signal(''); acc = signal(''); open = signal(false); error = signal('');
  email = ''; name = ''; address = '';
  shown = computed(() => {
    const q = this.q().trim().toLowerCase(), a = this.acc();
    return this.items().filter((c) => (!q || c.name.toLowerCase().includes(q) || c.email.includes(q)) && (!a || (a === 'yes') === c.activated) && matchesFilters(c.addonValues, this.filters()));
  });
  // What addons add, as in the list of orders.
  columns = addonColumns(this.api, 'customer'); filters = signal<AddonFilterValues>({}); message = signal(''); failed = signal('');
  hasButtons = computed(() => this.api.addonButtons().some((b) => b.on === 'customer'));
  readonly empty: ReadonlySet<string> = new Set(); selected = signal(this.empty);
  chosen = computed(() => this.shown().filter((c) => this.selected().has(c.id)).map((c) => c.id));
  filter(f: { id: string; value: string }) { const { [f.id]: _old, ...rest } = this.filters(); this.filters.set(f.value ? { ...rest, [f.id]: f.value } : rest); }
  select(id: string, on: boolean) { this.selected.update((s) => { const n = new Set(s); if (on) n.add(id); else n.delete(id); return n; }); }
  selectAll(on: boolean) { this.selected.set(on ? new Set(this.shown().map((c) => c.id)) : this.empty); }
  pressed(message: string) { this.failed.set(''); this.message.set(message); this.selected.set(this.empty); this.load(); }
  constructor() { this.load(); }
  private load() { this.api.customers().subscribe((c) => this.items.set(c)); }
  create() {
    this.error.set('');
    this.api.createCustomer({ email: this.email, name: this.name, address: this.address }).subscribe({
      next: (c) => this.router.navigate(['/customers', c.id]),
      error: (e) => this.error.set(e.error?.fields?.[0]?.message ? `Email: ${e.error.fields[0].message}` : e.error?.error ?? 'Could not create the customer.'),
    });
  }
}
