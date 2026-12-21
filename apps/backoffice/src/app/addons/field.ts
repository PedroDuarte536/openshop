import { Component, input, model } from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { AddonField } from '../api.service';

/** One simple field an addon declared (not secrets and tables). `tri`: yes/no can also be left open. */
@Component({
  selector: 'app-addon-field',
  imports: [FormsModule],
  template: `
    @let fd = f();
    @if (fd.type === 'boolean' && !tri()) {
      <label class="sw"><span><b>{{ fd.title }}</b>@if (fd.help) { <small>{{ fd.help }}</small> }</span><input type="checkbox" [attr.name]="name()" [ngModelOptions]="alone" [ngModel]="value()" (ngModelChange)="value.set($event)"><i></i></label>
      @if (error()) { <p class="ferr">{{ error() }}</p> }
    } @else if (fd.type === 'choices') {
      <fieldset class="fld" [class.req]="fd.required"><span>{{ fd.title }}</span>
        <div class="opts">@for (o of fd.options; track o.value) { <label class="chk"><input type="checkbox" [attr.name]="name() + '.' + o.value" [checked]="has(o.value)" (change)="pick(o.value)"> {{ o.label }}</label> }</div>
        @if (fd.help) { <small>{{ fd.help }}</small> } @if (error()) { <small class="ferr">{{ error() }}</small> }</fieldset>
    } @else {
      <label class="fld" [class.req]="fd.required"><span>{{ fd.title }}</span>
        @switch (fd.type) {
          @case ('choice') { <select class="inp" [attr.name]="name()" [ngModelOptions]="alone" [ngModel]="value()" (ngModelChange)="value.set($event)">@if (!fd.required || !value()) { <option [ngValue]="undefined"></option> }@for (o of fd.options; track o.value) { <option [ngValue]="o.value">{{ o.label }}</option> }</select> }
          @case ('boolean') { <select class="inp" [attr.name]="name()" [ngModelOptions]="alone" [ngModel]="value()" (ngModelChange)="value.set($event)"><option [ngValue]="undefined"></option><option [ngValue]="true">Yes</option><option [ngValue]="false">No</option></select> }
          @case ('multiline') { <textarea class="inp" [attr.name]="name()" [ngModelOptions]="alone" [ngModel]="value()" (ngModelChange)="value.set($event)"></textarea> }
          @case ('number') { <input class="inp" type="number" step="any" [attr.name]="name()" [ngModelOptions]="alone" [ngModel]="value()" (ngModelChange)="value.set($event)"> }
          @case ('integer') { <input class="inp" type="number" step="any" [attr.name]="name()" [ngModelOptions]="alone" [ngModel]="value()" (ngModelChange)="value.set($event)"> }
          @default { <input class="inp" [type]="fd.type === 'email' || fd.type === 'url' ? fd.type : 'text'" [attr.name]="name()" [ngModelOptions]="alone" [ngModel]="value()" (ngModelChange)="value.set($event)"> }
        }
        @if (fd.help) { <small>{{ fd.help }}</small> } @if (error()) { <small class="ferr">{{ error() }}</small> }</label>
    }`,
  styles: `fieldset{border:0;padding:0;margin:0 0 18px}.opts{display:flex;flex-wrap:wrap;gap:4px 18px}.ferr{color:var(--bad)!important;font-weight:600}p.ferr{margin:-10px 0 18px}`,
})
export class AddonFieldInput {
  f = input.required<AddonField>(); name = input.required<string>(); error = input(''); tri = input(false);
  value = model<unknown>();
  protected alone = { standalone: true };
  has = (v: string) => (this.value() as string[] | undefined)?.includes(v) ?? false;
  pick(v: string) { const cur = (this.value() as string[] | undefined) ?? []; this.value.set(cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v]); }
}
