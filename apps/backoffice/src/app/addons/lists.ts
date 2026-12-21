import { Component, computed, inject, input, output, signal } from '@angular/core';
import { Router } from '@angular/router';
import { UI } from '../config';
import { AddonButtonRef, AddonField, ApiService, RecordKind } from '../api.service';

/** What addons keep on a record: addon id -> key -> value. */
export type AddonValues = Record<string, Record<string, unknown>>;
/** The filters someone has set: `addon.<id>.<key>` -> a choice, "yes", "no", or "-" for no value. The same in the address of the product list. */
export type AddonFilterValues = Record<string, string>;
const keyOf = (addon: string, key: string) => `addon.${addon}.${key}`;

/** A value in words. */
export function fieldText(f: AddonField, v: unknown): string {
  if (v === undefined || v === null || v === '') return '';
  if (f.type === 'boolean') return v ? 'Yes' : 'No';
  return (Array.isArray(v) ? v : [v]).map((x) => f.options?.find((o) => o.value === x)?.label ?? String(x)).join(', ');
}

/** Whether a record has what the filters ask for. */
export function matchesFilters(values: AddonValues | undefined, filters: AddonFilterValues): boolean {
  return Object.entries(filters).every(([k, want]) => {
    const [, vendor, name, key] = k.split('.'), v = values?.[`${vendor}.${name}`]?.[key];
    return want === '-' ? v === undefined : typeof v === 'boolean' ? want === (v ? 'yes' : 'no') : v === want;
  });
}

/** Columns addons add to a list, for use in its table. */
export function addonColumns(api: ApiService, on: RecordKind) {
  return computed(() => api.addonLists().filter((l) => l.on === on).flatMap((l) => l.columns.map((f) => ({ id: keyOf(l.addon, f.key), title: f.title, name: l.name, text: (r: { addonValues?: AddonValues }) => fieldText(f, r.addonValues?.[l.addon]?.[f.key]) }))));
}

/** The filters addons add to a list. Nothing when there are none. */
@Component({
  selector: 'app-addon-filters',
  template: `@for (f of filters(); track f.id) {
    <select class="inp" [attr.aria-label]="f.title" [attr.data-filter]="f.id" [title]="'From the addon ' + f.name" (change)="change.emit({ id: f.id, value: $any($event.target).value })">
      <option value="" [selected]="!values()[f.id]">{{ f.title }}: any</option>
      @for (o of f.options; track o.value) { <option [value]="o.value" [selected]="values()[f.id] === o.value">{{ f.title }}: {{ o.label }}</option> }
    </select> }`,
  styles: `:host{display:contents}`,
})
export class AddonFilters {
  private api = inject(ApiService);
  on = input.required<RecordKind>(); values = input.required<AddonFilterValues>();
  change = output<{ id: string; value: string }>();
  filters = computed(() => this.api.addonLists().filter((l) => l.on === this.on()).flatMap((l) => l.filters.map((f) => ({
    id: keyOf(l.addon, f.key), title: f.title, name: l.name, options: [...(f.type === 'boolean' ? [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }] : f.options ?? []), { value: '-', label: 'not set' }],
  }))));
}

/** The buttons addons add for these records. They run the addon's code on the server, open one of its screens, or both. */
@Component({
  selector: 'app-addon-buttons',
  template: `@for (b of buttons(); track b.addon + b.id) { <button type="button" class="btn" [class.sm]="small()" [title]="'From the addon ' + b.name" [disabled]="!!busy()" (click)="press(b)">{{ busy() === b.addon + b.id ? 'Working…' : b.title }}</button> }`,
  styles: `:host{display:contents}`,
})
export class AddonButtons {
  private api = inject(ApiService); private router = inject(Router);
  on = input.required<RecordKind>(); ids = input.required<string[]>(); small = input(false);
  /** It is done. `message`: what the addon says about it. */
  done = output<{ message: string }>(); failed = output<string>();
  busy = signal('');
  buttons = computed(() => this.api.addonButtons().filter((b) => b.on === this.on()));
  press(b: AddonButtonRef) {
    if (this.ids().length > UI.addonMaxSelected) { this.failed.emit(`Select at most ${UI.addonMaxSelected} at a time for “${b.title}”.`); return; }
    const ids = this.ids(), open = () => this.router.navigate(['/addon-screens', b.addon, b.opens], { state: { selection: { type: b.on, ids } } });
    if (!b.action) { open(); return; }
    this.busy.set(b.addon + b.id);
    this.api.pressAddonButton(b.addon, b.id, ids).subscribe({
      next: (r) => { this.busy.set(''); if (b.opens) open(); else this.done.emit({ message: r.message ?? `${b.title}: done.` }); },
      error: (e) => { this.busy.set(''); this.failed.emit(e.error?.error ?? `“${b.title}” didn’t work. Please try again.`); },
    });
  }
}
