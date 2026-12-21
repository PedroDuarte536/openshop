import { Component, computed, inject, input } from '@angular/core';
import { ApiService } from '../api.service';
import { AddonFrame } from './frame';

/** A whole screen of an addon, opened from the menu. */
@Component({
  selector: 'app-addon-screen',
  imports: [AddonFrame],
  template: `
    @if (page(); as p) { <header class="page-h"><div><h1>{{ p.title }}</h1><p>{{ p.name }}</p></div></header><app-addon-frame [page]="p" [selection]="selection" /> }
    @else if (api.addonPagesLoaded()) { <header class="page-h"><div><h1>Not available</h1><p>This screen belongs to an addon that is off or was removed, or it isn't meant for your account. {{ api.me()?.sudo ? 'You can check under Addons.' : 'Ask ' + (api.me()?.owner?.name ?? 'the shop owner') + '.' }}</p></div></header> }`,
})
export class AddonScreen {
  protected api = inject(ApiService);
  // In the browser's history entry, so it is still there after a reload and gone when the screen is opened from the menu.
  selection = (history.state as { selection?: { type: string; ids: string[] } } | null)?.selection ?? null;
  addon = input.required<string>(); screen = input.required<string>();
  page = computed(() => this.api.addonPages().find((p) => p.kind === 'screen' && p.addon === this.addon() && p.id === this.screen()) ?? null);
}
