import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ApiService, Cost, CostOffer, CostUse } from '../api.service';
import { MoneyPipe } from '../money';

/** What addons add to orders on top of the products. The list fills itself; the owner can say that two are the same. */
@Component({
  selector: 'app-costs',
  imports: [FormsModule, RouterLink, MoneyPipe],
  template: `
    <header class="page-h">
      <div><a class="back-link" routerLink="/discounts">← Discounts</a><h1>Costs</h1>
        <p>What addons add to orders on top of the products, such as delivery. Offers can be for any of them. A cost stays here as long as an offer or an order has it, even without its addon.</p></div>
      @if (manage) { <div class="acts-h"><a class="btn primary" routerLink="/discounts/new" [queryParams]="{ cost: 'delivery' }">+ New offer</a></div> }
    </header>
    @if (error()) { <div class="alert" role="alert">{{ error() }}</div> }
    <div class="card">
      @if (rows().length) {
        <table class="tbl">
          <thead><tr><th>Cost</th><th>Tag</th><th>Added by</th><th>Offers on it</th><th class="num">Last 30 days</th><th>Counts as</th></tr></thead>
          <tbody>
            @for (r of rows(); track r.tag) {
              <tr [attr.data-cost]="r.tag">
                <td [class.sub]="!r.cost"><span [class.cell-main]="r.cost">{{ r.title }}</span></td>
                <td class="mono">{{ r.tag }}</td>
                <td class="cell-sub">@if (r.cost; as c) { @for (a of c.addedBy; track a.id; let last = $last) { {{ a.name }}{{ last ? '' : ', ' }} } @empty { Nothing now{{ c.lastAddedBy ? ' (last: ' + c.lastAddedBy + ')' : '' }} } } @else if (!r.now) { Not offered now }</td>
                <td class="cell-sub">@for (o of r.offers; track o.id) { <div><a [routerLink]="['/discounts', o.id]">{{ o.name }}</a>{{ note(o) }}</div> }</td>
                <td class="num">@if (r.use.orders) { {{ r.use.amount | money }}<div class="cell-sub">{{ r.use.orders }} {{ r.use.orders === 1 ? 'order' : 'orders' }}{{ r.use.given ? ', offers took off ' : '' }}@if (r.use.given) { {{ r.use.given | money }} }</div> } @else { – }</td>
                <td>@if (r.cost; as c) { @if (others(c).length || c.joinedTo) {
                  <select class="inp sm" [ngModel]="c.joinedTo ?? ''" (ngModelChange)="join(c, $event)" [disabled]="!manage || busy()" [attr.aria-label]="c.title + ' counts as'"><option value="">Itself</option>@for (o of others(c); track o.tag) { <option [value]="o.tag">{{ o.title }} ({{ o.tag }})</option> }</select> } }</td>
              </tr>
            }
          </tbody>
        </table>
      } @else { <div class="empty-state"><b>No costs yet</b>They appear when an addon adds something to orders. You can already make offers on delivery: they start working as soon as an addon delivers.</div> }
    </div>
    @if (items().length > 1) { <p class="cell-sub foot">Two addons can call the same thing differently, "shipping" and "delivery" for example. Choose what one counts as, and offers and reports treat them as one.</p> }`,
  styles: `.sub{padding-left:40px}.foot{margin-top:14px}.inp.sm{max-width:190px}td{vertical-align:top}`,
})
export class Costs {
  private api = inject(ApiService);
  manage = this.api.can('discounts.manage');
  items = signal<Cost[]>([]); error = signal(''); busy = signal(false);
  rows = computed(() => this.items().flatMap((c): { tag: string; title: string; cost: Cost | null; now: boolean; offers: CostOffer[]; use: CostUse }[] => [
    { tag: c.tag, title: c.title, cost: c, now: c.addedBy.length > 0, offers: c.offers, use: c.last30 }, ...c.options.map((o) => ({ tag: o.tag, title: o.title, cost: null, now: o.now, offers: o.offers, use: o.last30 })),
  ]));
  constructor() { this.api.costs().subscribe({ next: (c) => this.items.set(c), error: () => this.error.set('Could not load the costs.') }); }
  others = (c: Cost) => this.items().filter((x) => x.tag !== c.tag && !x.joinedTo);
  note = (o: CostOffer) => (o.state !== 'running' ? ` (${o.state})` : o.resting ? ' (resting)' : '');
  join(c: Cost, to: string) {
    this.busy.set(true); this.error.set('');
    this.api.joinCost(c.tag, to || null).subscribe({ next: (l) => { this.busy.set(false); this.items.set(l); }, error: (e) => { this.busy.set(false); this.error.set(e.error?.error ?? 'Could not change it.'); this.items.set([...this.items().map((x) => ({ ...x }))]); } });
  }
}
