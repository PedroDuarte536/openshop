import { Component, computed, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { ApiService, Themes, ThemeInfo } from './api.service';
import { SiteStatusBar } from './site-status';

const DRAWS: Record<string, string> = { home: 'front page', page: 'your pages', product: 'product page', category: 'category pages', search: 'search results', cart: 'cart', checkout: 'checkout', order: 'order page', account: 'account', setPassword: 'password page', message: '“not found” page' };

/** Which theme the shop uses: look at one first, use it, go back. */
@Component({
  selector: 'app-themes',
  imports: [DatePipe, RouterLink, SiteStatusBar],
  template: `
    <header class="page-h">
      <div><a class="back-link" routerLink="/pages">← Pages</a><h1>Themes</h1><p>A theme changes how your shop looks as a whole. What you designed in the page builder stays, and comes back when you go back.</p></div>
      @if (sudo) { <div class="acts-h"><a class="btn" routerLink="/addons">+ Install</a></div> }
    </header>
    <app-site-status [quiet]="true" />
    @if (error(); as e) { <div class="alert" role="alert"><b>{{ e.text }}</b>@for (i of e.issues; track $index) { <div class="mt">{{ i }}</div> }</div> }
    @if (done()) { <p class="ok-msg" role="status">{{ done() }}</p> }
    @if (t(); as t) {
      @if (t.before; as b) { <div class="banner back"><span>Until {{ b.at | date: 'd MMM, HH:mm' }} your shop used {{ b.name ?? own }}, with the colours of that time.</span><button class="btn sm" [disabled]="!!busy()" (click)="back()">{{ busy() === 'back' ? 'One moment…' : 'Go back to it' }}</button></div> }
      <div class="themes">
        <article class="card pad" [class.on]="t.current === null" data-theme="none">
          <div class="t-h"><h3>{{ own }}</h3>@if (t.current === null) { <span class="pill ok">In use</span> }</div>
          <p class="cell-sub">Everything as you designed it in the page builder: header, footer, product, category and search pages. With the colours you have now.</p>
          <p class="sw3" aria-hidden="true">@for (c of colours(t.look); track $index) { <i [style.background]="c"></i> }</p>
          @if (t.current !== null) { <div class="acts"><button class="btn sm" [disabled]="!!busy()" (click)="look(null, false)">{{ busy() === 'look:' ? 'Preparing…' : 'Look at it' }}</button><button class="btn sm primary" [disabled]="!!busy()" (click)="use(null, false)">{{ busy() === 'use:' ? 'One moment…' : 'Use it' }}</button></div> }
        </article>
        @for (x of t.items; track x.id) {
          <article class="card pad" [class.on]="x.inUse" [attr.data-theme]="x.id">
            <div class="t-h"><h3>{{ x.name }}</h3>@if (x.inUse) { <span class="pill ok">In use</span> }</div>
            <p class="cell-sub">{{ x.description }}</p>
            <p class="cell-sub">Version {{ x.version }} by {{ x.developer }}. Draws: {{ draws(x) }}.@if (x.blocks.length) { Brings blocks for your pages: {{ x.blocks.join(', ') }}. }</p>
            @if (x.look; as l) {
              <p class="sw3" aria-hidden="true">@for (c of colours(l); track $index) { <i [style.background]="c"></i> }</p>
              @if (!x.inUse) { <label class="chk"><input type="checkbox" [checked]="!without().has(x.id)" (change)="toggle(x.id)"> <span>With its colours, font and corners</span></label> }
            }
            <div class="acts">
              @if (!x.inUse) {
                <button class="btn sm" [disabled]="!!busy()" (click)="look(x.id, wants(x))">{{ busy() === 'look:' + x.id ? 'Preparing…' : 'Look at it' }}</button>
                <button class="btn sm primary" [disabled]="!!busy()" (click)="use(x.id, wants(x))">{{ busy() === 'use:' + x.id ? 'One moment…' : 'Use it' }}</button>
              }
              @if (sudo) { <a class="btn sm ghost" [routerLink]="['/addons', x.id]">{{ x.hasSettings ? 'Settings' : 'Details' }}</a> }
            </div>
          </article>
        }
      </div>
      <p class="hint">“Look at it” opens your shop with the theme, for you only, for two hours. The first time takes about ten seconds. Visitors notice nothing until you use it.</p>
    }`,
  styles: `.themes{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:18px}.card{display:flex;flex-direction:column;gap:10px}.card.on{outline:2px solid var(--brand,#2b4bff)}.card p{margin:0}.t-h{display:flex;align-items:center;gap:10px}.t-h h3{margin:0}.sw3 i{display:inline-block;width:26px;height:26px;border-radius:50%;margin-right:6px;border:1px solid #0002}.acts{margin-top:auto;justify-content:flex-start;gap:8px}.back{align-items:center}.mt{margin-top:6px;overflow-wrap:anywhere}`,
})
export class ThemesPage {
  private api = inject(ApiService);
  sudo = this.api.can('sudo'); own = "OpenShop's own look";
  t = signal<Themes | null>(null); busy = signal(''); done = signal(''); error = signal<{ text: string; issues: string[] } | null>(null);
  /** Themes to use without their colours. */
  without = signal(new Set<string>());
  constructor() { this.api.themes().subscribe({ next: (t) => this.t.set(t), error: () => this.error.set({ text: 'Could not load the themes.', issues: [] }) }); }
  colours = (l: Themes['look']) => [l.primary, l.accent, l.surface, l.bg, l.text];
  draws = (x: ThemeInfo) => [...(x.draws.layout ? ['what is around every page'] : []), ...x.draws.pages.map((p) => DRAWS[p] ?? p)].join(', ') || 'only its styles';
  wants = (x: ThemeInfo) => !!x.look && !this.without().has(x.id);
  toggle(id: string) { this.without.update((s) => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n; }); }
  private begin(what: string) { this.busy.set(what); this.error.set(null); this.done.set(''); }
  private fail = (e: { error?: { error?: string; issues?: { message: string }[] } }) => { this.busy.set(''); this.error.set({ text: e.error?.error ?? 'That didn’t work. Please try again.', issues: (e.error?.issues ?? []).map((i) => i.message) }); };
  look(id: string | null, look: boolean) {
    this.begin(`look:${id ?? ''}`);
    // Opened now, while it counts as a click, and sent to the shop when the pages are ready.
    const tab = window.open('about:blank', '_blank');
    this.api.previewTheme(id, look).subscribe({ next: (r) => { this.busy.set(''); const url = r.url ?? r.path; if (tab) tab.location.href = url; else this.done.set(`Your browser blocked the new tab. Open ${url}`); }, error: (e) => { tab?.close(); this.fail(e); } });
  }
  use(id: string | null, look: boolean) { this.begin(`use:${id ?? ''}`); this.api.useTheme({ id, look }).subscribe({ next: (t) => this.used(t), error: this.fail }); }
  back() { this.begin('back'); this.api.useTheme({ back: true }).subscribe({ next: (t) => this.used(t), error: this.fail }); }
  private used(t: Themes) { this.busy.set(''); this.t.set(t); this.done.set(`Your shop uses ${t.items.find((x) => x.inUse)?.name ?? this.own} now.`); }
}
