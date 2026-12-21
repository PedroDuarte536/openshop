import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AddonFrame } from './frame';
import { AddonPanels } from './panels';
import { AddonScreen } from './screen';
import { AddonPageRef, ApiService } from '../api.service';
import { button, mount } from '../testing/harness';

const page = (over: Partial<AddonPageRef> = {}): AddonPageRef => ({ addon: 'acme.parcel', name: 'Acme Parcel', kind: 'panel', id: 'delivery', title: 'Delivery', on: 'order', version: 'v1', url: '/api/addon-ui/t1/ui/order.html', ...over });

async function setup(p = page(), recordId: string | null = 'o-1') {
  const m = await mount(AddonFrame, { inputs: { page: p, recordId } });
  const frame = m.el.querySelector('iframe')!, win = frame.contentWindow!, out: Record<string, unknown>[] = [];
  vi.spyOn(win, 'postMessage').mockImplementation(((x: Record<string, unknown>) => { out.push(x); }) as never);
  const say = async (data: object, source: unknown = win) => { window.dispatchEvent(new MessageEvent('message', { data: { openshop: 1, ...data }, source: source as Window })); await m.settle(); };
  return { ...m, frame, out, say };
}

describe('Addon pages', () => {
  it('run in a frame that has no origin and can\'t open windows or leave', async () => {
    const m = await setup();
    expect(m.frame.getAttribute('sandbox')).toBe('allow-scripts allow-forms allow-downloads allow-modals');
    expect(m.frame.getAttribute('src')).toBe('/api/addon-ui/t1/ui/order.html');
    TestBed.resetTestingModule();
    const odd = await setup(page({ url: 'https://evil.example/' }));
    expect(odd.frame.getAttribute('src')).toBe('about:blank');
  });

  it('learn which record they are on and who is looking, and pass calls on to the addon\'s code', async () => {
    const m = await setup();
    await m.say({ t: 'ready' });
    expect(m.out[0]).toEqual({ openshop: 1, t: 'init', context: { addon: 'acme.parcel', view: 'delivery', record: { type: 'order', id: 'o-1' }, selection: null, user: { name: expect.any(String), owner: true } } });
    await m.say({ t: 'call', id: 1, action: 'ship', input: { fast: true } });
    const r = await m.reply('POST', '/api/addon-views/acme.parcel/delivery/call', { value: 'ACME-1' });
    expect(r.request.body).toEqual({ action: 'ship', input: { fast: true }, recordId: 'o-1' });
    expect(m.out[1]).toEqual({ openshop: 1, t: 'result', id: 1, value: 'ACME-1' });
    await m.say({ t: 'call', id: 2, action: 'ship' });
    await m.reply('POST', '/api/addon-views/acme.parcel/delivery/call', { error: "Acme doesn't deliver there" }, 422);
    expect(m.out[2]).toEqual({ openshop: 1, t: 'result', id: 2, error: "Acme doesn't deliver there" });
    await m.say({ t: 'call', id: 3, action: { a: 1 } });
    expect(m.out[3]['error']).toContain('name of an action');
  });

  it('messages from anywhere else are ignored, and so is anything unexpected', async () => {
    const m = await setup();
    await m.say({ t: 'call', id: 1, action: 'ship' }, window);
    await m.say({ t: 'call', id: 1, action: 'ship' }, null);
    window.dispatchEvent(new MessageEvent('message', { data: { t: 'call', id: 1, action: 'ship' }, source: m.frame.contentWindow }));
    await m.say({ t: 'height', height: 'tall' }); await m.say({ t: 'token' });
    m.http.expectNone(() => true);
    expect(m.frame.style.height).toBe('120px');
    await m.say({ t: 'height', height: 333.2 });
    expect(m.frame.style.height).toBe('334px');
    await m.say({ t: 'height', height: 1e9 });
    expect(m.frame.style.height).toBe('20000px');
  });

  it('may lead to records and, if the person agrees, to other sites; nowhere else', async () => {
    const m = await setup();
    const go = vi.spyOn(m.router, 'navigate').mockResolvedValue(true);
    await m.say({ t: 'record', type: 'order', id: 'abc-1' }); await m.say({ t: 'record', type: 'customer', id: 'c1' }); await m.say({ t: 'record', type: 'product', id: 'p1' });
    await m.say({ t: 'record', type: 'order', id: '../../team' }); await m.say({ t: 'record', type: 'team', id: 'x' });
    TestBed.inject(ApiService).addonPages.set([page({ kind: 'screen', id: 'list', on: null }), page({ addon: 'other.one', kind: 'screen', id: 'theirs', on: null })]);
    await m.say({ t: 'screen', id: 'list' }); await m.say({ t: 'screen', id: 'theirs' }); await m.say({ t: 'screen', id: '../team' });
    expect(go.mock.calls.pop()).toEqual([['/addon-screens', 'acme.parcel', 'list']]);
    expect(go.mock.calls).toEqual([[['/orders', 'abc-1']], [['/customers', 'c1']], [['/products'], { queryParams: { edit: 'p1' } }]]);
    for (const url of ['javascript:alert(1)', 'http://plain.example/', 'data:text/html,x', 'nonsense', 5]) await m.say({ t: 'link', url });
    expect(m.el.querySelector('.note-box')).toBeNull();
    await m.say({ t: 'link', url: 'https://acme.example/track?n=1' });
    expect(m.text('.note-box')).toContain('acme.example');
    const a = m.el.querySelector<HTMLAnchorElement>('.note-box a')!;
    expect([a.getAttribute('href'), a.target, a.rel]).toEqual(['https://acme.example/track?n=1', '_blank', 'noopener noreferrer']);
    await m.click(button(m.el, 'Cancel'));
    expect(m.el.querySelector('.note-box')).toBeNull();
  });

  it('a screen gets what was selected when one of the addon\'s buttons opened it', async () => {
    history.replaceState({ selection: { type: 'order', ids: ['o-1', 'o-2'] } }, '');
    const m = await mount(AddonScreen, { inputs: { addon: 'acme.parcel', screen: 'labels' } });
    TestBed.inject(ApiService).addonPages.set([page({ kind: 'screen', id: 'labels', on: null })]);
    await m.settle();
    const win = m.el.querySelector('iframe')!.contentWindow!, out: { context?: { selection: unknown } }[] = [];
    vi.spyOn(win, 'postMessage').mockImplementation(((x: object) => { out.push(x); }) as never);
    window.dispatchEvent(new MessageEvent('message', { data: { openshop: 1, t: 'ready' }, source: win }));
    expect(out[0].context!.selection).toEqual({ type: 'order', ids: ['o-1', 'o-2'] });
    history.replaceState(null, '');
  });

  it('a record shows the panels made for it; changes are passed on to its page', async () => {
    @Component({ imports: [AddonPanels], template: `<app-addon-panels on="order" recordId="o-1" (changed)="n.set(n() + 1)" />` })
    class Host { n = signal(0); }
    const m = await mount(Host);
    expect(m.all('iframe').length).toBe(0);
    TestBed.inject(ApiService).addonPages.set([page(), page({ id: 'c', on: 'customer' }), page({ id: 's', kind: 'screen', on: null }), page({ addon: 'b.b', name: 'Other', title: 'Labels' })]);
    await m.settle();
    expect(m.all('section').map((s) => s.getAttribute('aria-label'))).toEqual(['Delivery', 'Labels']);
    window.dispatchEvent(new MessageEvent('message', { data: { openshop: 1, t: 'changed' }, source: m.el.querySelector('iframe')!.contentWindow }));
    expect(m.cmp.n()).toBe(1);
  });

  it('a screen that isn\'t there (any more) says so, but only once that is known', async () => {
    const m = await mount(AddonScreen, { inputs: { addon: 'acme.parcel', screen: 'shipments' } });
    expect(m.text()).toBe('');
    const api = TestBed.inject(ApiService);
    api.loadAddonPages();
    await m.reply('GET', '/api/addon-views', { views: [] });
    expect(m.text()).toContain('Not available');
    const s = page({ id: 'shipments', kind: 'screen', on: null, title: 'Shipments' });
    api.loadAddonPages();
    await m.reply('GET', '/api/addon-views', { views: [s] });
    const frame = m.el.querySelector('iframe');
    // A new address for the same version doesn't load the page again; a new version does.
    api.loadAddonPages();
    await m.reply('GET', '/api/addon-views', { views: [{ ...s, url: '/api/addon-ui/t2/ui/order.html' }] });
    expect(m.el.querySelector('iframe')).toBe(frame);
    expect(frame!.getAttribute('src')).toBe('/api/addon-ui/t1/ui/order.html');
    api.loadAddonPages();
    await m.reply('GET', '/api/addon-views', { views: [{ ...s, version: 'v2', url: '/api/addon-ui/t3/ui/order.html' }] });
    expect(m.el.querySelector('iframe')!.getAttribute('src')).toBe('/api/addon-ui/t3/ui/order.html');
  });
});
