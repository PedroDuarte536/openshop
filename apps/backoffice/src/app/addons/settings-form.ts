import { Component, inject, input, output, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { AddonField, AddonSettings, AddonView, ApiService } from '../api.service';
import { AddonFieldInput } from './field';

type Row = Record<string, unknown>;

/**
 * The settings of an addon, drawn from the fields its developer declared. Secrets are only ever sent, never received:
 * the form shows that there is one. The addon checks everything before it is saved.
 */
@Component({
  selector: 'app-addon-settings',
  imports: [FormsModule, DatePipe, AddonFieldInput],
  template: `
    @if (s(); as st) {
      <form (ngSubmit)="save()" novalidate>
        @for (fd of st.fields; track fd.key) {
          @switch (fd.type) {
            @case ('table') {
              <div class="fld" [class.req]="fd.required"><span>{{ fd.title }}</span>
                @if (rows(fd.key).length) {
                  <table class="tbl mini"><thead><tr>@for (c of fd.columns; track c.key) { <th>{{ c.title }}{{ c.required ? ' *' : '' }}</th> }<th></th></tr></thead>
                    <tbody>@for (r of rows(fd.key); track $index; let i = $index) {
                      <tr>@for (c of fd.columns; track c.key) {
                        <td>
                          @if (c.type === 'choice') { <select class="inp" [name]="fd.key + i + c.key" [attr.name]="fd.key + i + c.key" [attr.aria-label]="c.title" [(ngModel)]="r[c.key]" (ngModelChange)="touch()"><option [ngValue]="undefined"></option>@for (o of c.options; track o.value) { <option [ngValue]="o.value">{{ o.label }}</option> }</select> }
                          @else if (c.type === 'boolean') { <input type="checkbox" [name]="fd.key + i + c.key" [attr.name]="fd.key + i + c.key" [attr.aria-label]="c.title" [(ngModel)]="r[c.key]" (ngModelChange)="touch()"> }
                          @else if (c.type === 'number' || c.type === 'integer') { <input class="inp" type="number" step="any" [name]="fd.key + i + c.key" [attr.name]="fd.key + i + c.key" [attr.aria-label]="c.title" [(ngModel)]="r[c.key]" (ngModelChange)="touch()"> }
                          @else { <input class="inp" [type]="kind(c)" [name]="fd.key + i + c.key" [attr.name]="fd.key + i + c.key" [attr.aria-label]="c.title" [(ngModel)]="r[c.key]" (ngModelChange)="touch()"> }
                          @if (err(fd.key + '.' + i + '.' + c.key); as e) { <small class="ferr">{{ e }}</small> }
                        </td>
                      }<td><button type="button" class="btn sm ghost" (click)="removeRow(fd.key, i)" [attr.aria-label]="'Remove row ' + (i + 1)">Remove</button></td></tr>
                    }</tbody></table>
                }
                <button type="button" class="btn sm" (click)="addRow(fd)" [disabled]="rows(fd.key).length >= (fd.maxItems ?? 500)">+ Add a row</button>
                @if (fd.help) { <small>{{ fd.help }}</small> } @if (err(fd.key)) { <small class="ferr">{{ err(fd.key) }}</small> }</div>
            }
            @case ('secret') {
              <div class="fld" [class.req]="fd.required">
                <label class="lbl" [attr.for]="'s-' + fd.key">{{ fd.title }}@if (fd.required) { <span class="star">*</span> }</label>
                @if (st.secrets[fd.key].set && !replacing().has(fd.key)) {
                  @if (removing().has(fd.key)) { <p class="saved">Will be removed when you save. <button type="button" class="btn sm ghost" (click)="keep(fd.key)">Keep it</button></p> }
                  @else {
                    <p class="saved"><span class="pill" [class.ok]="st.secrets[fd.key].usable" [class.bad]="!st.secrets[fd.key].usable">{{ st.secrets[fd.key].usable ? 'Saved' : 'Type it again' }}</span>
                      <span class="cell-sub">{{ st.secrets[fd.key].at | date: 'd MMM y, HH:mm' }}@if (!st.secrets[fd.key].usable) { . It was saved with another server's key and can't be opened here. }</span>
                      <button type="button" class="btn sm" (click)="replace(fd.key)">Replace</button>@if (!fd.required) { <button type="button" class="btn sm ghost" (click)="dropSecret(fd.key)">Remove</button> }</p>
                  }
                } @else { <input class="inp" type="password" autocomplete="new-password" [id]="'s-' + fd.key" [name]="fd.key" [attr.name]="fd.key" [(ngModel)]="secrets[fd.key]" (ngModelChange)="touch()"> }
                @if (fd.help) { <small>{{ fd.help }}</small> }<small>Stored encrypted. Nobody can read it here again.</small>
                @if (err(fd.key)) { <small class="ferr">{{ err(fd.key) }}</small> }</div>
            }
            @default { <app-addon-field [f]="fd" [name]="fd.key" [error]="err(fd.key)" [value]="values[fd.key]" (valueChange)="values[fd.key] = $event; touch()" /> }
          }
        }
        @if (error()) { <div class="alert" role="alert">{{ error() }}
          @if (refused()) { <div class="mt"><button type="button" class="btn sm" (click)="save(true)" [disabled]="saving()">Save anyway</button></div> }</div> }
        <div class="acts-h"><button class="btn primary" [disabled]="saving()">{{ saving() ? 'Checking…' : 'Save settings' }}</button>
          @if (changed()) { <button type="button" class="btn ghost" (click)="reset()" [disabled]="saving()">Undo changes</button> }</div>
        @if (msg()) { <p class="ok-msg mt" role="status">{{ msg() }}</p> }
      </form>
    } @else if (error()) { <div class="alert" role="alert">{{ error() }}</div> }`,
  styles: `
    .star{color:var(--bad)}.fld small+small{margin-top:2px}.saved{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:0}
    .ferr{color:var(--bad)!important;font-weight:600}.mini{margin-bottom:10px}.mini td{padding:6px 8px;vertical-align:top}.mini th{padding:8px}.mt{margin-top:10px}form>.fld,form>app-addon-field{display:block;max-width:640px}
  `,
})
export class AddonSettingsForm {
  private api = inject(ApiService);
  id = input.required<string>();
  /** The addon as it is after saving, and anything it had to say. */
  saved = output<{ addon: AddonView; notice: string | null }>();
  s = signal<AddonSettings | null>(null); error = signal(''); msg = signal(''); saving = signal(false); refused = signal(false); changed = signal(false);
  replacing = signal<ReadonlySet<string>>(new Set()); removing = signal<ReadonlySet<string>>(new Set());
  private issues = signal<Record<string, string>>({});
  values: Row = {}; secrets: Record<string, string> = {};

  ngOnInit() { this.load(); }
  load() { this.api.addonSettings(this.id()).subscribe({ next: (s) => this.set(s), error: (e) => this.error.set(e.error?.error ?? 'Could not load the settings.') }); }
  private set(s: AddonSettings) {
    this.values = structuredClone(s.values); this.secrets = {};
    this.s.set(s); this.issues.set({}); this.error.set(''); this.refused.set(false); this.changed.set(false); this.replacing.set(new Set()); this.removing.set(new Set());
  }
  reset() { this.set(this.s()!); this.msg.set(''); }
  touch() { this.changed.set(true); this.msg.set(''); }
  err = (path: string) => this.issues()[path] ?? '';
  kind = (f: AddonField) => (f.type === 'email' || f.type === 'url' ? f.type : 'text');

  rows = (key: string) => (this.values[key] as Row[] | undefined) ?? [];
  addRow(f: AddonField) { this.values[f.key] = [...this.rows(f.key), {}]; this.touch(); }
  removeRow(key: string, i: number) { this.values[key] = this.rows(key).filter((_, n) => n !== i); this.touch(); }

  private swap(s: typeof this.replacing, key: string, on: boolean) { s.update((x) => { const n = new Set(x); if (on) n.add(key); else n.delete(key); return n; }); this.touch(); }
  replace(key: string) { this.swap(this.replacing, key, true); }
  dropSecret(key: string) { this.swap(this.removing, key, true); }
  keep(key: string) { this.swap(this.removing, key, false); }

  save(skipCheck = false) {
    const s = this.s()!;
    // Empty inputs mean "no value"; the server checks everything.
    const clean = (r: Row): Row => Object.fromEntries(Object.entries(r).filter(([, v]) => v !== null && v !== undefined && v !== '').map(([k, v]) => [k, Array.isArray(v) ? v.map((x) => (x && typeof x === 'object' ? clean(x as Row) : x)) : v]));
    const secrets: Record<string, string | null> = Object.fromEntries(Object.entries(this.secrets).filter(([, v]) => v));
    for (const k of this.removing()) secrets[k] = null;
    this.saving.set(true); this.error.set(''); this.msg.set(''); this.issues.set({}); this.refused.set(false);
    this.api.saveAddonSettings(s.id, { values: clean(this.values), secrets, version: s.version, ...(skipCheck ? { skipCheck } : {}) }).subscribe({
      next: (r) => { this.saving.set(false); this.set(r.settings); this.msg.set('Settings saved.'); this.saved.emit({ addon: r.addon, notice: r.notice }); },
      error: (e) => {
        this.saving.set(false);
        this.issues.set(Object.fromEntries(((e.error?.fields ?? []) as { field: string; message: string }[]).map((f) => [f.field, f.message])));
        this.refused.set(e.error?.code === 'refused_by_addon');
        this.error.set(e.error?.error ?? 'Could not save the settings.');
      },
    });
  }
}
