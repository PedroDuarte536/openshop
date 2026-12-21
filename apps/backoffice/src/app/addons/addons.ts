import { Component, computed, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { Router, RouterLink } from '@angular/router';
import { AddonKept, AddonList, AddonReview, AddonSource, AddonView, ApiService } from '../api.service';
import { UI } from '../config';
import { statusOf } from './ui';
import { SiteStatusBar } from '../site-status';

interface Problem { message: string; issues: { path: string; message: string }[] }
/**
 * Addons (owner only). Every way in leads to the same review: what the addon is, what it can do, and what could do
 * harm, which has to be accepted item by item before it can be installed.
 */
@Component({
  selector: 'app-addons',
  imports: [DatePipe, RouterLink, SiteStatusBar],
  template: `
    <header class="page-h"><div><h1>Addons</h1><p>Themes and extensions for your shop. Only you (the owner) can see and change them.</p></div><a class="btn" routerLink="/database">Database</a></header>
    @if (problem(); as p) {
      <div class="alert" role="alert">{{ p.message }}
        @if (p.issues.length) { <ul class="issues">@for (i of p.issues; track $index) { <li><code>{{ i.path }}</code> {{ i.message }}</li> }</ul> }
      </div>
    }
    @if (warning()) { <div class="alert warn" role="alert">{{ warning() }}</div> }
    @if (done()) { <p class="ok-msg block-b" role="status">{{ done() }}</p> }

    @if (inShop()) { @for (n of [installs()]; track n) { <app-site-status [quiet]="true" /> } }

    @if (review(); as r) {
      <section class="card pad review" aria-label="Review">
        <div class="sec-row"><h2>{{ r.manifest.name }} {{ r.manifest.version }}</h2><span class="pill info">{{ kind(r.manifest) }}</span></div>
        <p class="cell-sub">By {{ r.manifest.developer.name }}@if (r.manifest.developer.url) { · {{ r.manifest.developer.url }} } · {{ r.manifest.id }}</p>
        @if (r.manifest.description) { <p>{{ r.manifest.description }}</p> }
        <p class="what"><b>{{ what(r) }}</b></p>

        <h3>What it can do</h3>
        @if (r.capabilities.length) {
          <ul class="caps">@for (c of r.capabilities; track c.id) { <li>{{ c.label }}@if (c.isNew) { <span class="pill info">New in this version</span> }</li> }</ul>
        } @else { <p class="cell-sub">It asks for nothing beyond its own files.</p> }

        @if (r.risks.length) {
          <div class="risks" role="group" aria-labelledby="risks-h">
            <h3 id="risks-h">{{ r.risks.length === 1 ? 'This could do harm' : 'These could do harm' }}</h3>
            <p>Only continue if you know and trust {{ r.manifest.developer.name }}. Your acceptance is recorded in the activity log.</p>
            @for (x of r.risks; track x.id) {
              <label class="chk risk"><input type="checkbox" [name]="x.id" [checked]="accepted().has(x.id)" (change)="toggle(x.id)" [disabled]="installing()">
                <span><b>{{ x.label }}</b><small>{{ x.risk }}</small><em>I accept this risk</em></span></label>
            }
          </div>
        }
        @for (n of r.notes; track n) { <p class="note-box">{{ n }}</p> }
        @if (r.dependencies.length) {
          <details><summary>{{ r.dependencies.length }} npm {{ r.dependencies.length === 1 ? 'package' : 'packages' }} will be downloaded</summary><p class="deps">{{ names(r.dependencies) }}</p></details>
        }
        <div class="acts-h mt">
          @if (r.action !== 'unchanged') {
            <button class="btn primary" [disabled]="installing() || accepted().size < r.risks.length" (click)="install(r)">{{ installing() ? 'Working…' : button(r) }}</button>
          }
          <button class="btn ghost" [disabled]="installing()" (click)="close()">{{ r.action === 'unchanged' ? 'Close' : 'Cancel' }}</button>
        </div>
        @if (installing() && r.dependencies.length) { <p class="hint" role="status">Downloading its packages. This can take a minute.</p> }
      </section>
    } @else {
      <label class="drop card" [class.busy]="reading()" [class.over]="over()" (dragover)="drag($event, true)" (dragleave)="drag($event, false)" (drop)="drop($event)">
        <input type="file" accept=".zip,application/zip" (change)="choose($event)" [disabled]="reading()">
        <b>{{ reading() ? 'Checking the addon…' : 'Drop an addon zip here, or click to choose one' }}</b>
        <small>Up to {{ list()?.maxZipMb ?? 20 }} MB. You'll see what it can do before anything is installed.</small>
      </label>
    }

    @if (list(); as l) {
      @if (l.folders.length) {
        <section class="card block"><table class="tbl">
          <thead><tr><th>In the server's addons folder, not installed</th><th></th></tr></thead>
          <tbody>@for (f of l.folders; track f.folder) {
            <tr><td><div class="cell-main">{{ f.name ? f.name + ' ' + f.version : f.folder }}</div><div class="cell-sub">{{ f.problem ?? 'Folder ' + f.folder + '. It does nothing until you install it.' }}</div></td>
              <td><div class="acts">@if (!f.problem) { <button class="btn sm" [disabled]="busy()" (click)="start({ folder: f.folder })">Review</button> }</div></td></tr>
          }</tbody></table></section>
      }
      <section class="card block">
        @if (l.items.length) {
          <table class="tbl"><thead><tr><th>Installed</th><th>Version</th><th>Status</th><th></th></tr></thead>
            <tbody>@for (a of l.items; track a.id) {
              <tr><td><a class="cell-main" [routerLink]="['/addons', a.id]">{{ a.manifest.name }}</a><div class="cell-sub">{{ kind(a.manifest) }} by {{ a.manifest.developer.name }}</div></td>
                <td>{{ a.manifest.version }}</td>
                <td><span class="pill" [class]="'pill ' + status(a).cls">{{ status(a).label }}</span>@if (status(a).help; as h) { <div class="cell-sub">{{ h }}</div> }</td>
                <td><div class="acts">
                  @if (a.status === 'changed') { <button class="btn sm" [disabled]="busy()" (click)="start({ folder: a.id })">Review changes</button> }
                  <a class="btn sm" [routerLink]="['/addons', a.id]">{{ a.hasSettings ? 'Settings' : 'Open' }}</a>
                </div></td></tr>
            }</tbody></table>
        } @else { <div class="empty-state"><b>No addons yet</b>Install your first one from a zip file.</div> }
      </section>
      @if (l.kept.length) {
        <section class="card block"><table class="tbl">
          <thead><tr><th>Data of removed addons</th><th></th></tr></thead>
          <tbody>@for (k of l.kept; track k.id) {
            <tr><td><div class="cell-main">{{ k.name }}</div><div class="cell-sub">From version {{ k.version }}@if (k.removedAt) {, removed {{ k.removedAt | date: 'd MMM y, HH:mm' }}}. It finds its data again if you install it.</div></td>
              <td><div class="acts"><button class="btn sm danger" [class.armed]="armed() === k.id" [disabled]="busy()" (click)="eraseKept(k)">{{ armed() === k.id ? 'Click to erase for good' : 'Erase data' }}</button></div></td></tr>
          }</tbody></table></section>
      }
      @if (l.developerMode) { <p class="hint">Developer mode is on for this server: addons keep working when their files are edited.</p> }
    }`,
  styles: `
    .block-b{margin-bottom:18px}.alert.warn{background:#FFF6E3;color:#7A4A00;border-color:#E39A12}
    .drop.card{overflow:visible;border:2px dashed var(--line)}.drop.over{border-color:var(--cobalt);background:#F3F5FF}
    .review h2{font-size:22px}.review h3{font-size:16px;margin:20px 0 8px}.what{margin:14px 0 0}
    .caps{margin:0;padding-left:20px}.caps li{margin:4px 0}.caps .pill{margin-left:8px}
    .risks{margin-top:20px;padding:16px 18px;border-radius:14px;background:#FFF6E3;border-left:4px solid #E39A12}
    .risks h3{margin-top:0}.risks p{margin:0 0 12px}
    .risk{align-items:flex-start;margin:0;padding:10px 0;border-top:1px solid #F3DFB4;cursor:pointer}.risk input{margin-top:4px}
    .risk small{display:block;font-weight:500}.risk em{display:block;margin-top:2px;font-style:normal;font-size:12.5px;color:var(--warn)}
    .issues{margin:8px 0 0;padding-left:20px;font-weight:500}.issues li{margin:3px 0}code{font-size:12.5px}
    details{margin-top:14px}summary{cursor:pointer;font-weight:700}.deps{overflow-wrap:anywhere;color:var(--mut);font-size:12.5px}
  `,
})
export class Addons {
  private api = inject(ApiService); private router = inject(Router);
  list = signal<AddonList | null>(null); review = signal<AddonReview | null>(null); problem = signal<Problem | null>(null); done = signal(''); warning = signal('');
  reading = signal(false); installing = signal(false); over = signal(false); armed = signal('');
  accepted = signal<ReadonlySet<string>>(new Set());
  busy = computed(() => this.reading() || this.installing());
  private source: AddonSource | null = null;

  /** Parts of addons are compiled into the shop's pages: whether that works is told here too. */
  inShop = computed(() => !!this.list()?.items.some((a) => !!a.manifest.storefront?.blocks?.length || a.manifest.checkout?.steps?.some((s) => s.component)));
  installs = signal(0);
  constructor() { this.done.set(history.state?.done ?? ''); this.warning.set(history.state?.notice ?? ''); this.load(); }
  private load() { this.api.addons().subscribe({ next: (l) => this.list.set(l), error: (e) => this.fail(e, 'Could not load your addons.') }); }
  private fail(e: { status?: number; error?: { error?: string; issues?: Problem['issues'] } }, fallback: string) {
    const message = e.status === 413 ? `This file is too big (at most ${this.list()?.maxZipMb ?? 20} MB).` : e.error?.error ?? fallback;
    this.problem.set({ message, issues: e.error?.issues ?? [] });
  }

  // ---------------------------------------------------------------- choose
  drag(e: DragEvent, on: boolean) { e.preventDefault(); this.over.set(on); }
  drop(e: DragEvent) { e.preventDefault(); this.over.set(false); if (!this.busy()) this.read(e.dataTransfer?.files[0]); }
  choose(e: Event) { const i = e.target as HTMLInputElement; this.read(i.files?.[0]); i.value = ''; }
  private read(file?: File) {
    if (!file) return;
    this.done.set(''); this.problem.set(null);
    if (!/\.zip$/i.test(file.name)) { this.problem.set({ message: 'Addons are zip files. Choose the .zip you were given, without unpacking it.', issues: [] }); return; }
    const max = this.list()?.maxZipMb;
    if (max && file.size > max * 1024 * 1024) { this.fail({ status: 413 }, ''); return; }
    this.reading.set(true);
    const r = new FileReader();
    r.onload = () => this.start({ zip: String(r.result).split(',')[1] ?? '' });
    r.onerror = () => { this.reading.set(false); this.problem.set({ message: 'The file could not be read.', issues: [] }); };
    r.readAsDataURL(file);
  }
  start(source: AddonSource) {
    this.done.set(''); this.warning.set(''); this.problem.set(null); this.reading.set(true);
    this.api.reviewAddon(source).subscribe({
      next: (r) => { this.reading.set(false); this.source = source; this.accepted.set(new Set()); this.review.set(r); window.scrollTo?.({ top: 0 }); },
      error: (e) => { this.reading.set(false); this.fail(e, 'The addon could not be checked.'); },
    });
  }

  // ---------------------------------------------------------------- review
  toggle(id: string) { this.accepted.update((s) => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n; }); }
  close() { this.review.set(null); this.source = null; this.problem.set(null); }
  install(r: AddonReview) {
    this.problem.set(null); this.installing.set(true);
    this.api.installAddon(this.source!, [...this.accepted()], r.fingerprint).subscribe({
      next: (a) => {
        this.installing.set(false); this.close(); this.api.loadAddonPages();
        // What comes next is on the addon's own page: its settings, or why it couldn't be turned on.
        if (a.status === 'waiting' || a.notice) { this.router.navigate(['/addons', a.id], { state: { notice: a.notice ?? `${a.manifest.name} ${a.manifest.version} is installed. Fill in its settings to start it.` } }); return; }
        this.done.set(`${a.manifest.name} ${a.manifest.version} is installed.`); this.installs.update((n) => n + 1); this.load();
      },
      error: (e) => {
        this.installing.set(false); this.fail(e, 'The addon could not be installed.');
        // Something new to accept, or other files than reviewed: show the current review instead of a dead end.
        if (['risks_not_accepted', 'package_changed'].includes(e.error?.code)) {
          const p = this.problem();
          this.api.reviewAddon(this.source!).subscribe({ next: (n) => { this.accepted.set(new Set()); this.review.set(n); this.problem.set(p); }, error: () => undefined });
        }
      },
    });
  }
  what(r: AddonReview) {
    switch (r.action) {
      case 'install': return 'New addon.';
      case 'upgrade': return `Upgrades version ${r.installedVersion}, which is installed now.`;
      case 'downgrade': return `This is older than version ${r.installedVersion}, which is installed now.`;
      case 'replace': return `Version ${r.installedVersion} is installed now, with different files. These replace them.`;
      case 'unchanged': return 'This is exactly what is installed already. There is nothing to do.';
    }
  }
  button(r: AddonReview) { return { install: 'Install', upgrade: `Upgrade to ${r.manifest.version}`, downgrade: `Go back to ${r.manifest.version}`, replace: 'Use these files', unchanged: '' }[r.action]; }
  names = (d: { name: string; version: string }[]) => d.map((x) => `${x.name} ${x.version}`).join(', ');

  // ---------------------------------------------------------------- installed
  kind = (m: { type: string }) => ({ theme: 'Theme', database: 'Database' })[m.type] ?? 'Extension';
  status = (a: AddonView) => statusOf(a, this.list()?.apiVersion);
  eraseKept(k: AddonKept) {
    if (this.armed() !== k.id) { this.armed.set(k.id); setTimeout(() => { if (this.armed() === k.id) this.armed.set(''); }, UI.confirmMs); return; }
    this.armed.set(''); this.problem.set(null); this.done.set('');
    this.api.eraseAddonData(k.id).subscribe({ next: () => { this.done.set(`The data of ${k.name} was erased.`); this.load(); }, error: (e) => this.fail(e, 'The data could not be erased.') });
  }
}
