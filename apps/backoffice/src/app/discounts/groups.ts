import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ApiService, DiscountView, OfferGroup, OfferGroups } from '../api.service';
import { UI } from '../config';
import { STATE_CLASS, STATE_LABEL } from './ui';

/** "Only one of these": of the offers in a group, an order gets one. */
@Component({
  selector: 'app-offer-groups',
  imports: [FormsModule, RouterLink],
  template: `
    <header class="page-h">
      <div><a class="back-link" routerLink="/discounts">← Discounts</a><h1>Only one of these</h1>
        <p>Offers in the same group never apply to the same order. The shopper gets the best one, and can choose another.</p></div>
      @if (manage && !edit()) { <div class="acts-h"><button class="btn primary" (click)="start(null)">+ New group</button></div> }
    </header>
    @if (error()) { <div class="alert" role="alert">{{ error() }}</div> }
    @if (tooMany(); as c) { <div class="banner" role="status">A cart could have more than {{ c.most }} combinations of your offers. The {{ c.most }} most promising are compared, so the best price isn't certain. Put offers that belong together in the same group, or use fewer groups.</div> }
    @if (edit(); as e) {
      <form class="card pad block-b" (ngSubmit)="save()">
        <h3>{{ e.id ? 'Change this group' : 'New group' }}</h3>
        <label class="fld req"><span>Name (only you see it)</span><input class="inp" name="name" [(ngModel)]="e.name" maxlength="80" placeholder="e.g. One thank-you per order"></label>
        <span class="lbl">Offers</span>
        <input class="inp" type="search" name="q" [ngModel]="q()" (ngModelChange)="q.set($event)" placeholder="Find offers by name" aria-label="Find offers">
        <div class="picks">@for (d of choices(); track d.id) { <label><input type="checkbox" [checked]="e.ids.has(d.id)" (change)="toggle(d.id)"> {{ d.name }} <small>{{ label[d.state] }}</small></label> } @empty { <small>No offers match.</small> }</div>
        <div class="acts-h"><button class="btn primary" [disabled]="busy() || !e.name.trim()">{{ e.id ? 'Save group' : 'Create group' }}</button><button class="btn" type="button" (click)="edit.set(null)">Cancel</button></div>
      </form>
    }
    <div class="card">
      @if (items().length) {
        <table class="tbl">
          <thead><tr><th>Group</th><th>Only one of these</th><th></th></tr></thead>
          <tbody>
            @for (g of items(); track g.id) {
              <tr><td class="cell-main">{{ g.name }}</td>
                <td>@for (o of g.offers; track o.id) { <div><a [routerLink]="['/discounts', o.id]">{{ o.name }}</a> <span class="pill" [class]="'pill ' + cls[o.state]">{{ label[o.state] }}</span></div> } @empty { <span class="cell-sub">No offers yet</span> }</td>
                <td><div class="acts">@if (manage) { <button class="btn sm" (click)="start(g)">Change</button><button class="btn sm danger" [class.armed]="armed() === g.id" (click)="remove(g)">{{ armed() === g.id ? 'Click to confirm' : 'Delete' }}</button> }</div></td></tr>
            }
          </tbody>
        </table>
      } @else { <div class="empty-state"><b>No groups yet</b>For example "Black Friday or creator": creators' codes never come on top of Black Friday prices.</div> }
    </div>`,
  styles: `.block-b{margin-bottom:18px}.lbl{display:block;font-weight:700;margin:6px 0}.picks{margin:10px 0 16px}td{vertical-align:top}td .pill{margin-left:6px}`,
})
export class OfferGroupsPage {
  private api = inject(ApiService);
  manage = this.api.can('discounts.manage'); label = STATE_LABEL; cls = STATE_CLASS;
  data = signal<OfferGroups | null>(null); offers = signal<DiscountView[]>([]); error = signal(''); busy = signal(false); armed = signal(''); q = signal('');
  edit = signal<{ id?: string; name: string; ids: Set<string>; version?: number } | null>(null);
  items = computed(() => this.data()?.items ?? []);
  tooMany = computed(() => { const c = this.data()?.combinations; return c && c.worst > c.most ? c : null; });
  choices = computed(() => { const q = this.q().trim().toLowerCase(), ids = this.edit()?.ids; return this.offers().filter((d) => (d.status !== 'archived' || ids?.has(d.id)) && (!q || d.name.toLowerCase().includes(q))).slice(0, 200); });
  constructor() {
    this.api.offerGroups().subscribe({ next: (g) => this.data.set(g), error: () => this.error.set('Could not load the groups.') });
    if (this.manage) this.api.discounts().subscribe((d) => this.offers.set(d));
  }
  start(g: OfferGroup | null) { this.error.set(''); this.q.set(''); this.edit.set(g ? { id: g.id, name: g.name, ids: new Set(g.offers.map((o) => o.id)), version: g.version } : { name: '', ids: new Set() }); }
  toggle(id: string) { const e = this.edit()!; if (!e.ids.delete(id)) e.ids.add(id); this.edit.set({ ...e }); }
  private fail = (what: string) => (e: { error?: { error?: string } }) => { this.busy.set(false); this.error.set(e.error?.error ?? what); };
  save() {
    const e = this.edit()!;
    this.busy.set(true); this.error.set('');
    this.api.saveOfferGroup({ id: e.id, name: e.name.trim(), discountIds: [...e.ids], version: e.version }).subscribe({ next: (g) => { this.busy.set(false); this.data.set(g); this.edit.set(null); }, error: this.fail('Could not save the group.') });
  }
  remove(g: OfferGroup) {
    if (this.armed() !== g.id) { this.armed.set(g.id); setTimeout(() => { if (this.armed() === g.id) this.armed.set(''); }, UI.confirmMs); return; }
    this.armed.set('');
    this.api.deleteOfferGroup(g.id).subscribe({ next: (d) => this.data.set(d), error: this.fail('Could not delete the group.') });
  }
}
