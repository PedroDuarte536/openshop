import { Component, computed, DestroyRef, ElementRef, inject, input, output, signal, viewChild } from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';
import { Router } from '@angular/router';
import { AddonPageRef, ApiService } from '../api.service';
import { UI } from '../config';

type Message = { openshop?: number; t?: string; id?: number; action?: unknown; input?: unknown; height?: unknown; type?: unknown; url?: unknown };
const RECORD = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * A page of an addon. It runs in a sandboxed frame without an origin: it can't reach this window, the session or the
 * API, and it can't open other pages. All it can do is send the messages handled here. Calls go to the addon's own code
 * on the server, with the rights of whoever is signed in.
 */
@Component({
  selector: 'app-addon-frame',
  template: `
    @if (link(); as l) { <p class="note-box" role="status">{{ page().name }} wants to open <b>{{ l.host }}</b>. <a class="btn sm" [href]="l.href" target="_blank" rel="noopener noreferrer" (click)="link.set(null)">Open in a new tab</a> <button type="button" class="btn sm ghost" (click)="link.set(null)">Cancel</button></p> }
    @if (slow()) { <p class="cell-sub" role="status">{{ page().name }} hasn't loaded yet. If it stays like this, its page has a mistake; the addon's developer can help.</p> }
    <iframe #frame [src]="src()" [title]="page().title" sandbox="allow-scripts allow-forms allow-downloads allow-modals" referrerpolicy="no-referrer" [style.height.px]="height()"></iframe>`,
  styles: `iframe{display:block;width:100%;border:0;background:transparent}.note-box{margin:0 0 12px}`,
})
export class AddonFrame {
  private api = inject(ApiService); private router = inject(Router); private sanitizer = inject(DomSanitizer);
  page = input.required<AddonPageRef>();
  recordId = input<string | null>(null);
  /** What was selected when a button of the addon opened this screen. */
  selection = input<{ type: string; ids: string[] } | null>(null);
  /** The addon changed something about the record. */
  changed = output<void>();
  height = signal(120); slow = signal(false); link = signal<{ host: string; href: string } | null>(null);
  private frame = viewChild.required<ElementRef<HTMLIFrameElement>>('frame');
  // The address comes from our own server; anything else is never loaded.
  src = computed(() => this.sanitizer.bypassSecurityTrustResourceUrl(this.page().url.startsWith('/api/addon-ui/') ? this.page().url : 'about:blank'));

  constructor() {
    const hear = (e: MessageEvent) => { if (e.source && e.source === this.frame().nativeElement.contentWindow && (e.data as Message)?.openshop === 1) this.on(e.data as Message); };
    window.addEventListener('message', hear);
    const t = setTimeout(() => this.slow.set(true), UI.addonPageSlowMs);
    this.ready = () => { clearTimeout(t); this.slow.set(false); };
    inject(DestroyRef).onDestroy(() => { window.removeEventListener('message', hear); clearTimeout(t); });
  }
  private ready: () => void;
  // A frame without an origin can't be addressed by one. It only ever gets its own addon's answers.
  private post(m: object) { this.frame().nativeElement.contentWindow?.postMessage({ openshop: 1, ...m }, '*'); }

  private on(m: Message) {
    switch (m.t) {
      case 'ready': {
        this.ready();
        const p = this.page(), me = this.api.me();
        this.post({ t: 'init', context: { addon: p.addon, view: p.id, record: p.on ? { type: p.on, id: this.recordId() } : null, selection: this.selection(), user: { name: me?.name ?? '', owner: !!me?.sudo } } });
        break;
      }
      case 'height': if (typeof m.height === 'number' && Number.isFinite(m.height)) this.height.set(Math.min(Math.max(Math.ceil(m.height), 24), 20_000)); break;
      case 'call': {
        const id = m.id, p = this.page();
        if (typeof m.action !== 'string') { this.post({ t: 'result', id, error: 'call needs the name of an action' }); break; }
        this.api.callAddon(p.addon, p.id, m.action, m.input ?? null, this.recordId()).subscribe({
          next: (r) => this.post({ t: 'result', id, value: r.value }),
          error: (e) => this.post({ t: 'result', id, error: e.error?.error ?? 'The server could not be reached.' }),
        });
        break;
      }
      case 'record': {
        const id = String((m as { id?: unknown }).id);
        if (!RECORD.test(id)) break;
        if (m.type === 'order') this.router.navigate(['/orders', id]);
        if (m.type === 'customer') this.router.navigate(['/customers', id]);
        if (m.type === 'product') this.router.navigate(['/products'], { queryParams: { edit: id } });
        break;
      }
      case 'screen': { const p = this.page(), id = (m as { id?: unknown }).id; if (this.api.addonPages().some((x) => x.kind === 'screen' && x.addon === p.addon && x.id === id)) this.router.navigate(['/addon-screens', p.addon, id]); break; }
      // Never opened by itself: an address can carry data, so the person sees where it leads and decides.
      case 'link': if (typeof m.url === 'string' && URL.canParse(m.url) && new URL(m.url).protocol === 'https:') this.link.set({ host: new URL(m.url).host, href: new URL(m.url).href }); break;
      case 'changed': this.changed.emit(); break;
    }
  }
}
