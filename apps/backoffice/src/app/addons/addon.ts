import { Component, computed, DestroyRef, effect, inject, input, signal, untracked } from '@angular/core';
import { DatePipe } from '@angular/common';
import { Router, RouterLink } from '@angular/router';
import { forkJoin } from 'rxjs';
import { AddonEvent, AddonEvents, AddonLogLine, AddonView, ApiService } from '../api.service';
import { UI } from '../config';
import { AddonSettingsForm } from './settings-form';
import { statusOf } from './ui';

const EVENT: Record<string, string> = { 'order.placed': 'New order', 'order.status_changed': 'Order status changed', 'product.changed': 'Products changed', 'customer.created': 'New customer', 'time.hourly': 'Every hour', 'time.daily': 'Every day' };

const SLOT: Record<string, string> = { 'page.top': 'At the top of every page', 'page.bottom': 'At the bottom of every page', 'product.after-buy': 'On product pages, under “Add to cart”', 'product.bottom': 'At the bottom of product pages', 'category.top': 'At the top of category pages', 'category.bottom': 'At the bottom of category pages', 'cart.items': 'In the cart, under the products', 'cart.summary': 'In the cart, under the total', 'checkout.summary': 'In the checkout, under the total', 'order.details': 'On the page of an order' };

/** One installed addon: whether it runs, its settings, what it has been doing, what it may do, and removing it. */
@Component({
  selector: 'app-addon',
  imports: [DatePipe, RouterLink, AddonSettingsForm],
  template: `
    <a class="back-link" routerLink="/addons">← Addons</a>
    @if (a(); as a) {
      <header class="page-h"><div><h1>{{ a.manifest.name }}</h1><p>{{ a.manifest.version }} by {{ a.manifest.developer.name }} · <span class="pill" [class]="'pill ' + status().cls">{{ status().label }}</span></p></div>
        @if (a.status === 'halted') { <button class="btn primary" [disabled]="busy()" (click)="turn(true)">Start again</button> }
        @else if (a.status !== 'installed' && a.manifest.type !== 'database') { <button class="btn" [class.primary]="!a.enabled" [disabled]="busy()" (click)="turn(!a.enabled)">{{ busy() ? 'Working…' : a.enabled ? 'Turn off' : 'Turn on' }}</button> }
      </header>
      @if (error()) { <div class="alert" role="alert">{{ error() }}</div> }
      @if (notice()) { <div class="alert warn" role="alert">{{ notice() }}</div> }
      @if (status().help) { <p class="note-box block-b">{{ status().help }}</p> }
      @if (a.manifest.description) { <p>{{ a.manifest.description }}</p> }

      @if (a.hasSettings) { <section class="card pad block"><h3>Settings</h3><app-addon-settings [id]="a.id" (saved)="saved($event)" /></section> }

      @if (a.manifest.type === 'theme') { <section class="card pad block"><h3>Theme</h3><p class="hint-top">{{ a.enabled ? 'Your shop uses it now.' : 'Look at your shop with it, and use it, on the page with all themes.' }}</p><a class="btn" routerLink="/themes">Themes</a></section> }
      @if (a.manifest.type === 'database') { <section class="card pad block"><h3>Database</h3><p class="hint-top">{{ a.status === 'on' ? 'Your shop keeps everything in it.' : 'Your shop can move to it.' }}</p><a class="btn" routerLink="/database">Choose a database</a></section> }
      @if (a.manifest.storefront; as s) {
        <section class="card pad block"><h3>In the shop</h3>
          @if (s.slots?.length) {
            <p class="hint-top">These appear by themselves. Turn off what you don't want there.</p>
            @for (x of s.slots; track x.slot + x.block) { <label class="sw"><span><b>{{ blockTitle(x.block) }}</b><small>{{ where(x.slot) }}</small></span><input type="checkbox" [name]="x.slot + '/' + x.block" [checked]="!a.slotsOff?.includes(x.slot + '/' + x.block)" [disabled]="busy()" (change)="toggleSlot(x.slot + '/' + x.block)"><i></i></label> }
          }
          @if (s.blocks?.length) { <p class="cell-sub">For your pages, in the page builder under “From addons”: {{ blockNames() }}.</p> }
        </section>
      }
      @if (a.places?.length) {
        <section class="card pad block"><h3>In the backoffice</h3><p class="hint-top">What it adds to your screens. Turn off what you don't want there.</p>
          @for (x of a.places; track x.key) { <label class="sw"><span><b>{{ x.title }}</b><small>{{ x.where }}</small></span><input type="checkbox" [name]="x.key" [checked]="!a.slotsOff?.includes(x.key)" [disabled]="busy()" (change)="toggleSlot(x.key)"><i></i></label> }
        </section>
      }
      @if (ev(); as ev) { @if (ev.items.length || a.manifest.events?.length) {
        <section class="card block">
          <div class="pad sec-row"><h3>Events</h3><small>{{ ev.counts.done }} handled · {{ ev.counts.pending }} waiting · {{ ev.counts.failed }} failed
            @if (retryable()) { <button class="btn sm" [disabled]="busy()" (click)="retry()">Try again now</button> }</small></div>
          @if (ev.items.length) {
            <table class="tbl"><thead><tr><th>When</th><th>What happened</th><th>State</th></tr></thead>
              <tbody>@for (e of ev.items.slice(0, 15); track e.id) {
                <tr><td class="cell-sub">{{ e.at | date: 'd MMM, HH:mm:ss' }}</td><td><div>{{ eventName(e) }}</div><div class="cell-sub">{{ about(e) }}</div></td>
                  <td><span class="pill" [class.ok]="e.state === 'done'" [class.bad]="e.state === 'failed'" [class.warn]="e.state === 'pending' && !!e.error">{{ e.state === 'done' ? 'Handled' : e.state === 'failed' ? 'Failed' : e.error ? 'Will try again' : 'Waiting' }}</span>
                    @if (e.error && e.state !== 'done') { <div class="cell-sub">{{ e.error }}@if (e.state === 'pending') { . Next attempt {{ e.nextAt | date: 'HH:mm:ss' }} }</div> }</td></tr>
              }</tbody></table>
          } @else { <p class="pad cell-sub">Nothing has happened yet.</p> }
        </section>
      } }

      <section class="card block">
        <div class="pad sec-row"><h3>Log</h3><button class="btn sm" (click)="refresh()">Refresh</button></div>
        @if (log().length) { <ol class="log">@for (l of log(); track l.id) { <li [class]="l.level"><time>{{ l.at | date: 'd MMM, HH:mm:ss' }}</time><span>{{ l.message }}</span></li> }</ol> }
        @else { <p class="pad cell-sub">Nothing yet.</p> }
      </section>

      <section class="card pad block about"><h3>About</h3>
        <dl>
          <dt>Can</dt><dd>@for (c of a.capabilities; track c.id) { <div>{{ c.label }}</div> } @empty { Nothing beyond its own files }</dd>
          @if (a.acceptedRisks.length) { <dt>Risks you accepted</dt><dd>@for (x of a.acceptedRisks; track x.id) { <div>{{ x.label }} <small>({{ x.at | date: 'd MMM y, HH:mm' }}, version {{ x.version }})</small></div> }</dd> }
          @if (a.storage; as st) { @if (st.collections.length || st.fields.length) { <dt>Its data</dt><dd>@for (c of st.collections; track c.name) { <div>{{ c.name }}: {{ c.count }}</div> } @for (f of st.fields; track $index) { <div>“{{ f.title }}” on {{ f.record }}s</div> }</dd> } }
          @if (a.dependencies.length) { <dt>npm packages</dt><dd class="deps">{{ packages() }}</dd> }
          <dt>Installed from</dt><dd>{{ a.source === 'zip' ? 'a zip' : 'a folder on the server' }}, {{ a.updatedAt | date: 'd MMM y, HH:mm' }}</dd>
          <dt>Id</dt><dd>{{ a.id }}</dd>
        </dl></section>

      <section class="card pad block danger-zone"><h3>Remove {{ a.manifest.name }}</h3>
        <p class="hint-top">It stops at once and its keys and passwords are deleted. {{ a.source === 'folder' ? 'Its folder stays on the server.' : '' }}</p>
        @if (a.offers?.length) {
          <div class="note-box resting">{{ a.offers!.length === 1 ? 'This offer is' : 'These offers are' }} on costs that only {{ a.manifest.name }} adds. Without it, {{ a.offers!.length === 1 ? 'it rests, and works' : 'they rest, and work' }} again as soon as another addon adds the same:
            @for (o of a.offers; track o.id; let last = $last) { <a [routerLink]="['/discounts', o.id]">{{ o.name }}</a>{{ o.active ? '' : ' (paused)' }}{{ last ? '.' : ', ' }} }
            @if (activeOffers().length) { <p><button class="btn sm" type="button" [disabled]="busy()" (click)="pauseOffers()">Pause {{ activeOffers().length === 1 ? 'it' : 'them' }} now</button></p> }</div>
        }
        @if (hasData()) { <label class="chk"><input type="checkbox" name="erase" [checked]="erase()" (change)="erase.set(!erase())"> <span>Also erase its data and settings. Otherwise they stay, and it finds them again if you install it later.</span></label> }
        <button class="btn danger" [class.armed]="armed()" [disabled]="busy()" (click)="remove()">{{ armed() ? (erase() ? 'Click to remove it and erase its data' : 'Click to confirm') : 'Remove' }}</button>
      </section>
    } @else if (error()) { <div class="alert" role="alert">{{ error() }}</div> }`,
  styles: `
    .block-b{margin-bottom:18px}.alert.warn{background:#FFF6E3;color:#7A4A00;border-color:#E39A12}.sec-row h3{margin:0}.sec-row small{display:flex;align-items:center;gap:12px}
    .log{list-style:none;margin:0;padding:0 24px 18px;max-height:340px;overflow:auto;font-size:13px}.log li{display:grid;grid-template-columns:130px 1fr;gap:12px;padding:5px 0;border-top:1px solid #EEF0F6}.log time{color:var(--mut)}.log span{overflow-wrap:anywhere;white-space:pre-wrap}
    .log .error span{color:var(--bad);font-weight:600}.log .warn span{color:var(--warn)}
    dl{display:grid;grid-template-columns:160px 1fr;gap:8px 16px;margin:0}dt{font-weight:700}dd{margin:0}.deps{overflow-wrap:anywhere;color:var(--mut);font-size:12.5px}.danger-zone .chk{align-items:flex-start;margin-bottom:14px}.resting{margin-bottom:14px}.resting p{margin:10px 0 0}
  `,
})
export class AddonPage {
  private api = inject(ApiService); private router = inject(Router);
  id = input.required<string>();
  a = signal<AddonView | null>(null); ev = signal<AddonEvents | null>(null); log = signal<AddonLogLine[]>([]);
  error = signal(''); notice = signal(''); busy = signal(false); armed = signal(false); erase = signal(false);
  status = computed(() => statusOf(this.a()!));
  packages = computed(() => this.a()!.dependencies.map((d) => `${d.name} ${d.version}`).join(', '));
  retryable = computed(() => !!this.ev()?.items.some((e) => e.state === 'failed' || (e.state === 'pending' && e.error)));
  hasData = computed(() => { const a = this.a(); return !!a && (a.hasSettings || !!a.storage?.collections.length || !!a.storage?.fields.length); });

  blockTitle = (id: string) => this.a()?.manifest.storefront?.blocks?.find((b) => b.id === id)?.title ?? id;
  blockNames = computed(() => this.a()?.manifest.storefront?.blocks?.map((b) => b.title).join(', ') ?? '');
  where = (slot: string) => SLOT[slot] ?? slot;
  toggleSlot(key: string) {
    const off = new Set(this.a()!.slotsOff ?? []);
    if (!off.delete(key)) off.add(key);
    this.busy.set(true); this.error.set('');
    this.api.setAddonSlots(this.id(), [...off]).subscribe({ next: (a) => { this.busy.set(false); this.a.set(a); this.api.loadAddonPages(); }, error: this.fail('Could not change it.') });
  }
  activeOffers = computed(() => this.a()?.offers?.filter((o) => o.active) ?? []);
  pauseOffers() {
    this.busy.set(true);
    forkJoin(this.activeOffers().map((o) => this.api.discountAction(o.id, 'pause'))).subscribe({ next: () => { this.busy.set(false); this.refresh(); }, error: this.fail('Could not pause the offers.') });
  }

  constructor() {
    effect(() => { const id = this.id(); untracked(() => { this.notice.set(history.state?.notice ?? ''); this.load(id); }); });
    // Events and the log move by themselves; looking again while the page is open saves reloading it.
    const t = setInterval(() => { if (this.a() && document.visibilityState === 'visible') this.refresh(); }, UI.addonRefreshMs);
    inject(DestroyRef).onDestroy(() => clearInterval(t));
  }
  private load(id: string) {
    this.api.addon(id).subscribe({ next: (a) => { this.a.set(a); this.refresh(); }, error: (e) => this.error.set(e.status === 404 ? "This addon isn't installed." : e.error?.error ?? 'Could not load the addon.') });
  }
  refresh() {
    const id = this.id();
    this.api.addonEvents(id).subscribe({ next: (e) => this.ev.set(e), error: () => undefined });
    this.api.addonLog(id).subscribe({ next: (l) => this.log.set(l.items), error: () => undefined });
    this.api.addon(id).subscribe({ next: (a) => this.a.set(a), error: () => undefined });
  }
  private done(r: { addon: AddonView; notice: string | null }) { this.busy.set(false); this.a.set(r.addon); this.notice.set(r.notice ?? ''); this.refresh(); this.api.loadAddonPages(); }
  private fail = (fallback: string) => (e: { error?: { error?: string } }) => { this.busy.set(false); this.error.set(e.error?.error ?? fallback); };
  saved(r: { addon: AddonView; notice: string | null }) { this.error.set(''); this.done(r); }
  turn(on: boolean) { this.busy.set(true); this.error.set(''); this.notice.set(''); this.api.switchAddon(this.id(), on).subscribe({ next: (r) => this.done(r), error: this.fail(on ? 'Could not turn it on.' : 'Could not turn it off.') }); }
  retry() { this.busy.set(true); this.api.retryAddonEvents(this.id()).subscribe({ next: () => { this.busy.set(false); setTimeout(() => this.refresh(), UI.addonRetryMs); }, error: this.fail('Could not try again.') }); }
  remove() {
    if (!this.armed()) { this.armed.set(true); setTimeout(() => this.armed.set(false), UI.confirmMs); return; }
    const name = this.a()!.manifest.name, erased = this.erase();
    this.armed.set(false); this.busy.set(true); this.error.set('');
    this.api.removeAddon(this.id(), erased).subscribe({ next: (r) => { this.api.loadAddonPages(); this.router.navigate(['/addons'], { state: { done: `${name} was removed${erased ? ' and its data erased' : ''}.`, notice: r.notice ?? '' } }); }, error: this.fail('Could not remove it.') });
  }
  eventName = (e: AddonEvent) => EVENT[e.type] ?? e.type;
  about(e: AddonEvent) {
    const d = e.data as { orderId?: string; from?: string; to?: string; productIds?: string[]; slot?: string };
    if (d.orderId) return `Order ${d.orderId.slice(0, 8)}${d.to ? `: ${d.from} → ${d.to}` : ''}`;
    if (d.productIds) return `${d.productIds.length} ${d.productIds.length === 1 ? 'product' : 'products'}`;
    return d.slot ?? '';
  }
}
