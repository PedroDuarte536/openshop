import { Component, computed, inject, input, output } from '@angular/core';
import { ApiService } from '../api.service';
import { AddonFrame } from './frame';

/** What addons add to the page of an order, a product or a customer. Nothing when there is nothing. */
@Component({
  selector: 'app-addon-panels',
  imports: [AddonFrame],
  styles: `.sec-row{margin-bottom:14px}.sec-row h3{margin:0}`,
  template: `@for (p of panels(); track p.addon + p.id) { <section class="card pad block" [attr.aria-label]="p.title"><div class="sec-row"><h3>{{ p.title }}</h3><small>{{ p.name }}</small></div><app-addon-frame [page]="p" [recordId]="recordId()" (changed)="changed.emit()" /></section> }`,
})
export class AddonPanels {
  private api = inject(ApiService);
  on = input.required<'order' | 'product' | 'customer'>();
  recordId = input.required<string>();
  changed = output<void>();
  panels = computed(() => this.api.addonPages().filter((p) => p.kind === 'panel' && p.on === this.on()));
}
