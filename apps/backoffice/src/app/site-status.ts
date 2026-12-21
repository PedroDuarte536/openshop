import { Component, DestroyRef, inject, input, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { RouterLink } from '@angular/router';
import { ApiService, SiteStatus } from './api.service';

/** Whether visitors have the newest pages. While they are being made, it looks again every second. */
@Component({
  selector: 'app-site-status',
  imports: [DatePipe, RouterLink],
  template: `
    @if (s(); as s) { @if (!quiet() || s.state === 'publishing' || s.state === 'failed') {
      <div class="site" [class.bad]="s.state === 'failed'" role="status">
        @switch (s.state) {
          @case ('publishing') { <span class="pill info">Publishing</span><span>{{ s.total ? s.done + ' of ' + s.total + ' pages checked' : 'Preparing the pages, a few seconds…' }}</span> }
          @case ('published') { <span class="pill ok">Up to date</span><span>{{ s.pages }} pages, last published {{ s.publishedAt | date: 'd MMM, HH:mm:ss' }}</span> }
          @case ('off') { <span class="pill">Made on request</span><span>This server makes each page when someone opens it.</span> }
          @case ('failed') { <span class="pill bad">Problem</span><span>{{ s.publishedAt ? 'Visitors still have the earlier pages, with your newest content.' : "The shop can't be shown yet." }}</span> }
        }
        @if (s.state !== 'off') { <button class="btn sm" (click)="again()" [disabled]="s.state === 'publishing'">Publish again</button> }
      </div>
      @if (s.error; as e) { <div class="alert" role="alert"><b>The pages couldn't be prepared:</b> {{ e.message }}@if (api.can('sudo') && addonOf(e.message); as id) { <div class="mt">This comes from an addon. <a [routerLink]="['/addons', id]">Open {{ id }}</a> to turn it off or install another version.</div> }
        @if (e.log) { <details><summary>Everything the compiler said</summary><pre>{{ e.log }}</pre></details> }</div> }
      @if (s.problems.length) { <div class="alert" role="alert"><b>{{ s.problems.length }} {{ s.problems.length === 1 ? 'page has a problem' : 'pages have a problem' }}. The others are fine.</b><ul>@for (p of s.problems.slice(0, 10); track p.address) { <li>{{ p.address }}: {{ p.message }}</li> }</ul></div> }
    } }`,
  styles: `.site{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin:0 0 18px;color:var(--mut)}.site .btn{margin-left:auto}pre{white-space:pre-wrap;font-size:12px;max-height:260px;overflow:auto}.mt{margin-top:8px}details{margin-top:8px}`,
})
export class SiteStatusBar {
  api = inject(ApiService);
  s = signal<SiteStatus | null>(null);
  /** Only while something is going on, or wrong. */
  quiet = input(false);
  private timer?: ReturnType<typeof setTimeout>;
  constructor() { this.load(); inject(DestroyRef).onDestroy(() => clearTimeout(this.timer)); }
  load() { this.api.site().subscribe({ next: (s) => this.set(s), error: () => undefined }); }
  private set(s: SiteStatus) { this.s.set(s); clearTimeout(this.timer); if (s.state === 'publishing') this.timer = setTimeout(() => this.load(), 1000); }
  again() { this.s.update((s) => s && { ...s, state: 'publishing' as const, total: 0, error: null }); this.api.publishSite().subscribe({ next: (s) => this.set(s), error: () => this.load() }); }
  /** Errors start with the file: acme.parcel/shop/Map.svelte:1:30. */
  addonOf = (message: string) => /^([a-z0-9]+\.[a-z0-9]+)\//.exec(message)?.[1] ?? null;
}
