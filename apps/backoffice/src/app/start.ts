import { Component, computed, inject } from '@angular/core';
import { ApiService } from './api.service';
import { AddonFrame } from './addons/frame';

/** What addons have to say first thing. It is only in the menu when there is something on it for you. */
@Component({
  selector: 'app-start',
  imports: [AddonFrame],
  template: `
    <header class="page-h"><div><h1>Start</h1><p>{{ api.me()?.name ? 'Hello ' + api.me()!.name + '. ' : '' }}What needs you now.</p></div></header>
    @if (cards().length) {
      <div class="cards">@for (c of cards(); track c.addon + c.id) { <section class="card pad" [attr.aria-label]="c.title"><div class="sec-row"><h3>{{ c.title }}</h3><small>{{ c.name }}</small></div><app-addon-frame [page]="c" /></section> }</div>
    } @else if (api.addonPagesLoaded()) { <div class="card"><div class="empty-state"><b>Nothing here yet</b>Addons can put cards on this page.</div></div> }`,
  styles: `.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(380px,1fr));gap:18px;align-items:start}.sec-row{margin-bottom:14px}.sec-row h3{margin:0}`,
})
export class StartPage { protected api = inject(ApiService); cards = computed(() => this.api.addonPages().filter((p) => p.kind === 'card')); }
