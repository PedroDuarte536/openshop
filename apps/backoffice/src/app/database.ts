import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ApiService, DatabaseCheck, DatabaseDriver, DatabaseState } from './api.service';
import { AddonFieldInput } from './addons/field';
import { UI } from './config';

/**
 * Which database the shop uses (owner only). Another one is first tried out; then the shop moves to it while it is
 * open. The move goes on on the server, so this page only shows how far it is.
 */
@Component({
  selector: 'app-database',
  imports: [DatePipe, DecimalPipe, FormsModule, RouterLink, AddonFieldInput],
  template: `
    <header class="page-h"><div><h1>Database</h1><p>Where your shop keeps everything it knows: products, orders, customers, pages. It uses one at a time.</p></div><a class="btn" routerLink="/addons">Addons</a></header>
    @if (error()) { <div class="alert" role="alert">{{ error() }}</div> }
    @if (s(); as st) {
      @if (going(); as m) {
        <section class="card pad block" aria-label="Move">
          <h2>Moving from {{ m.from.name }} to {{ m.to.name }}</h2>
          <ol class="steps">@for (x of STEPS; track $index) { <li [class.on]="step() === $index" [class.done]="step() > $index">{{ x }}</li> }</ol>
          <div class="progress" role="progressbar" [attr.aria-valuenow]="pct()" aria-valuemin="0" aria-valuemax="100"><i [style.width.%]="pct()"></i></div>
          <p class="hint" role="status">{{ m.progress.documents | number }} of about {{ m.progress.total | number }} records.
            @if (m.state === 'copying') { Your shop goes on as usual. You can leave this page. }
            @else { The last part: orders and changes wait until it is done. It can't be stopped any more. }</p>
          @if (m.state === 'copying') { <button class="btn" [disabled]="busy()" (click)="cancel()">Stop the move</button> }
        </section>
      } @else if (st.move; as m) {
        @if (m.state === 'done') { <p class="ok-msg block" role="status">Your shop moved from {{ m.from.name }} to {{ m.to.name }} on {{ m.endedAt | date: 'd MMM y, HH:mm' }}. The old database ({{ m.from.about }}) is still there, as it was at that moment. Delete it when you are sure you don't need it any more.</p> }
        @else if (m.state === 'cancelled') { <p class="note-box block">The move to {{ m.to.name }} was stopped. Your shop is still on {{ m.from.name }}, and nothing is lost.</p> }
        @else { <div class="alert" role="alert">The move to {{ m.to.name }} failed: {{ m.error }} <br>Your shop is still on {{ m.from.name }}, and nothing is lost. You can try again.</div> }
      }

      <section class="card pad block in-use"><div class="sec-row"><h2>{{ st.current.name }}</h2><span class="pill ok">In use</span></div>
        <p>{{ st.current.about }}</p>
        <p class="cell-sub">@if (st.current.fromEnvironment) { Chosen by whoever started this server. } @else { Since {{ st.current.since | date: 'd MMM y, HH:mm' }}. }
          {{ st.servers > 1 ? st.servers + ' servers use it.' : '' }}</p></section>

      @if (!going()) {
        <h2 class="h-sub">Move to another database</h2>
        <p class="sub">Everything is copied while your shop is open, compared, and then the shop switches over. At the end, orders and changes wait for a moment: about ten seconds for every 100,000 records. If anything goes wrong, your shop stays where it is.</p>
        @for (d of st.drivers; track d.id) {
          <section class="card pad block" [attr.aria-label]="d.name">
            <div class="sec-row"><div><h3>{{ d.name }}</h3><small class="cell-sub">{{ d.included ? 'Comes with OpenShop' : 'Addon by ' + d.developer }}, version {{ d.version }}</small></div>
              @if (open() !== d.id) { <button class="btn" (click)="choose(d)">{{ d.id === st.current.driver ? 'Use another one…' : 'Use this…' }}</button> }</div>
            <p>{{ d.description }}</p>
            @if (open() === d.id) {
              <form (ngSubmit)="check(d)" novalidate>
                @for (f of d.fields; track f.key) {
                  @if (f.type === 'secret') {
                    <label class="fld" [class.req]="f.required"><span>{{ f.title }}</span><input class="inp" type="password" autocomplete="off" [attr.name]="f.key" [ngModelOptions]="alone" [ngModel]="secrets[f.key]" (ngModelChange)="secrets[f.key] = $event; changed()">
                      @if (f.help) { <small>{{ f.help }}</small> }<small>Stored encrypted on the server. Nobody can read it here again.</small>@if (issues()[f.key]) { <small class="ferr">{{ issues()[f.key] }}</small> }</label>
                  } @else { <app-addon-field [f]="f" [name]="f.key" [error]="issues()[f.key] ?? ''" [value]="values[f.key]" (valueChange)="values[f.key] = $event; changed()" /> }
                }
                @if (problem()) { <div class="alert" role="alert">{{ problem() }}</div> }
                @if (found(); as c) {
                  <div class="note-box found" role="status"><b>It works:</b> {{ c.about }}.
                    @switch (c.found.kind) {
                      @case ('empty') { It is empty, ready for your shop. }
                      @case ('unfinished') { It has a copy in it that was never finished, which will be replaced. }
                      @default { <p class="warnt">There is a shop in it: {{ c.found.name || 'without a name' }}, with {{ c.found.products | number }} products, {{ c.found.orders | number }} orders and {{ c.found.customers | number }} customers. {{ c.found.movedAt ? 'Your shop left it on ' + (c.found.movedAt | date: 'd MMM y, HH:mm') + '.' : '' }}</p>
                        <label class="chk"><input type="checkbox" name="replace" [checked]="replace()" (change)="replace.set(!replace())"> <span>Delete what is in it, and put my shop as it is now there instead</span></label> }
                    }
                  </div>
                }
                <div class="acts-h">
                  @if (found(); as c) { <button type="button" class="btn primary" [disabled]="busy() || (c.found.kind === 'shop' && !replace())" (click)="move(d)">{{ busy() ? 'Starting…' : 'Move my shop to it' }}</button> }
                  @else { <button class="btn primary" [disabled]="busy()">{{ busy() ? 'Trying it out…' : 'Try it out' }}</button> }
                  <button type="button" class="btn ghost" [disabled]="busy()" (click)="open.set('')">Cancel</button>
                </div>
                @if (!found()) { <p class="hint">Nothing is changed yet: this opens the database, tests everything OpenShop needs from it, and looks what is in it.</p> }
              </form>
            }
          </section>
        }
      }
    }`,
  styles: `.in-use p{margin:4px 0}.sec-row h2,.sec-row h3{margin:0}h2.h-sub{margin:28px 0 4px}form{max-width:680px;margin-top:14px}.ferr{color:var(--bad)!important;font-weight:600}.found{margin-bottom:16px}.found p{margin:8px 0}.warnt{font-weight:600}`,
})
export class DatabasePage {
  private api = inject(ApiService);
  protected STEPS = ['Copy everything', 'Copy what has changed since', 'Switch over']; protected alone = { standalone: true };
  s = signal<DatabaseState | null>(null); error = signal(''); busy = signal(false);
  open = signal(''); problem = signal(''); issues = signal<Record<string, string>>({}); found = signal<DatabaseCheck | null>(null); replace = signal(false);
  values: Record<string, unknown> = {}; secrets: Record<string, string> = {};
  going = computed(() => { const m = this.s()?.move; return m && (m.state === 'copying' || m.state === 'closing') ? m : null; });
  step = computed(() => { const m = this.going(); return !m ? 0 : m.state === 'closing' ? 2 : m.progress.pass > 1 ? 1 : 0; });
  pct = computed(() => { const p = this.going()?.progress; return p && p.total ? Math.min(100, Math.round((p.documents / p.total) * 100)) : 0; });

  constructor() {
    this.load();
    const t = setInterval(() => { if (this.going()) this.load(); }, UI.databasePollMs);
    inject(DestroyRef).onDestroy(() => clearInterval(t));
  }
  // A failed look while it moves isn't worth a message: the next one follows.
  private load() { this.api.database().subscribe({ next: (s) => this.s.set(s), error: (e) => { if (!this.going()) this.error.set(e.error?.error ?? 'Could not load the database settings.'); } }); }

  choose(d: DatabaseDriver) {
    this.values = { ...Object.fromEntries(d.fields.filter((f) => f.default !== undefined).map((f) => [f.key, f.default])), ...d.values };
    this.secrets = {}; this.changed(); this.open.set(d.id);
  }
  /** What was tried out isn't what is in the form any more. */
  changed() { this.found.set(null); this.replace.set(false); this.problem.set(''); this.issues.set({}); }
  private target = (d: DatabaseDriver) => {
    const filled = (r: Record<string, unknown>) => Object.fromEntries(Object.entries(r).filter(([, v]) => v !== null && v !== undefined && v !== ''));
    return { driver: d.id, values: filled(this.values), secrets: filled(this.secrets) as Record<string, string> };
  };
  private fail = (fallback: string) => (e: { error?: { error?: string; fields?: { field: string; message: string }[] } }) => {
    this.busy.set(false);
    this.issues.set(Object.fromEntries((e.error?.fields ?? []).map((f) => [f.field, f.message])));
    this.problem.set(e.error?.error ?? fallback);
  };
  check(d: DatabaseDriver) {
    this.changed(); this.busy.set(true);
    this.api.checkDatabase(this.target(d)).subscribe({ next: (c) => { this.busy.set(false); this.found.set(c); }, error: this.fail('It could not be tried out.') });
  }
  move(d: DatabaseDriver) {
    this.busy.set(true); this.problem.set('');
    this.api.moveDatabase({ ...this.target(d), ...(this.replace() ? { replace: true } : {}) }).subscribe({
      next: (s) => { this.busy.set(false); this.open.set(''); this.s.set(s); window.scrollTo?.({ top: 0 }); },
      error: (e) => { this.found.set(null); this.fail('The move could not be started.')(e); },
    });
  }
  cancel() { this.busy.set(true); this.api.cancelDatabaseMove().subscribe({ next: (s) => { this.busy.set(false); this.s.set(s); }, error: (e) => { this.busy.set(false); this.error.set(e.error?.error ?? 'It could not be stopped.'); } }); }
}
