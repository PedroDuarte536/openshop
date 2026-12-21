import { TestBed } from '@angular/core/testing';
import { ApiService, type AddonButtonRef, type AddonField, type AddonListRef, type RecordKind } from '../api.service';
import { Customers } from '../customers/list';
import { CustomerPage } from '../customers/detail';
import { OrderPage } from '../order';
import { Orders } from '../orders';
import { Products } from '../products/list';
import { StartPage } from '../start';
import { button, mount, type Mounted } from '../testing/harness';
import { customerDetail, customers, facets, meFor, order, page, products } from '../testing/fixtures';

const f = (key: string, type: AddonField['type'], over: Partial<AddonField> = {}): AddonField => ({ key, title: key, help: null, required: false, type, ...over });
const state = f('state', 'choice', { title: 'State', options: [{ value: 'open', label: 'To be sent' }, { value: 'sent', label: 'Sent' }] }), fast = f('fast', 'boolean', { title: 'Fast' });
const lists = (on: RecordKind): AddonListRef[] => [{ addon: 'acme.parcel', name: 'Acme Parcel', on, columns: [state, f('boxes', 'choices', { title: 'Boxes', options: [{ value: 's', label: 'Small' }] })], filters: [state, fast] }];
const buttons = (on: RecordKind): AddonButtonRef[] => [{ addon: 'acme.parcel', name: 'Acme Parcel', id: 'sent', title: 'Mark as sent', on, action: true, opens: null }, { addon: 'acme.parcel', name: 'Acme Parcel', id: 'print', title: 'Print labels', on, action: false, opens: 'labels' }];
const values = (v: Record<string, unknown>) => ({ addonValues: { 'acme.parcel': v } });
function adds(on: RecordKind) { const api = TestBed.inject(ApiService); api.addonLists.set(lists(on)); api.addonButtons.set(buttons(on)); return api; }
const column = (m: Mounted<unknown>, name: string) => { const i = m.all('thead th').findIndex((t) => t.textContent!.trim() === name); return m.all('tbody tr').map((r) => r.children[i].textContent!.trim()); };
const boxes = (m: Mounted<unknown>) => m.all('tbody input[type=checkbox]') as HTMLInputElement[];

describe('What addons add to lists', () => {
  async function orders() {
    const m = await mount(Orders);
    await m.reply('GET', '/api/orders', [order({ ...values({ state: 'open', fast: true, boxes: ['s'] }), addons: [{ addon: 'acme.parcel', name: 'Acme Parcel', items: [{ title: 'State', value: 'To be sent' }, { title: 'Note', value: 'By bike' }] }] }), order({ id: 'o2', ...values({ state: 'sent', fast: false }) }), order({ id: 'o3' })]);
    return m;
  }
  it('orders: nothing to select and no filters without addons', async () => {
    const m = await orders();
    expect([boxes(m).length, m.all('.toolbar').length, m.text('.addon')]).toEqual([0, 0, 'Acme Parcel: State To be sent, Note By bike']);
  });
  it('orders: columns in words, filters, and what has a column isn\'t said twice', async () => {
    const m = await orders();
    adds('order'); await m.settle();
    expect(column(m, 'State')).toEqual(['To be sent', 'Sent', '—']);
    expect(column(m, 'Boxes')).toEqual(['Small', '—', '—']);
    expect(m.text('.addon')).toBe('Acme Parcel: Note By bike');
    const by = (v: string, key = 'state') => m.select(`[data-filter="addon.acme.parcel.${key}"]`, v);
    await by('open'); expect(column(m, 'State')).toEqual(['To be sent']);
    await by('-'); expect(column(m, 'State')).toEqual(['—']);
    await by(''); await by('no', 'fast'); expect(column(m, 'State')).toEqual(['Sent']);
    await by('open'); expect(m.text('.empty-state')).toContain('No orders match');
    await m.click(button(m.el, 'Show all orders'));
    expect(m.all('tbody tr').length).toBe(3);
  });
  it('orders: a button is for the selected ones that are shown, and says what the addon says', async () => {
    const m = await orders();
    adds('order'); await m.settle();
    await m.click('input[aria-label="Select all orders shown"]');
    expect(m.text('.bulkbar')).toContain('3 selected');
    await m.select('[data-filter="addon.acme.parcel.state"]', 'open');
    expect(m.text('.bulkbar')).toContain('1 selected');
    await m.click(button(m.el, 'Mark as sent'));
    expect((await m.reply('POST', '/api/addon-buttons/acme.parcel/sent', { error: 'Acme is closed' }, 422)).request.body).toEqual({ ids: ['o1'] });
    expect(m.text('.err')).toBe('Acme is closed');
    await m.click(button(m.el, 'Mark as sent'));
    await m.reply('POST', '/api/addon-buttons/acme.parcel/sent', { message: '1 order is on its way' });
    expect(m.text('.ok-msg')).toBe('1 order is on its way');
    expect(m.all('.bulkbar').length).toBe(0);
    await m.reply('GET', '/api/orders', [order(values({ state: 'open' }))]);
    await m.click(boxes(m)[0]);
    const go = vi.spyOn(m.router, 'navigate').mockResolvedValue(true);
    await m.click(button(m.el, 'Print labels'));
    expect(go).toHaveBeenCalledWith(['/addon-screens', 'acme.parcel', 'labels'], { state: { selection: { type: 'order', ids: ['o1'] } } });
  });
  it('too many at once are refused before anything is sent', async () => {
    const m = await mount(Orders);
    await m.reply('GET', '/api/orders', Array.from({ length: 201 }, (_, i) => order({ id: `o${i}` })));
    adds('order'); await m.settle();
    await m.click('input[aria-label="Select all orders shown"]');
    await m.click(button(m.el, 'Mark as sent'));
    expect(m.text('.err')).toContain('Select at most 200');
  });
  it('the page of an order and of a customer has the buttons too', async () => {
    const m = await mount(OrderPage, { inputs: { id: 'o1' } });
    adds('order');
    await m.reply('GET', '/api/orders/o1', order());
    await m.click(button(m.el, 'Mark as sent'));
    await m.reply('POST', '/api/addon-buttons/acme.parcel/sent', { message: null });
    await m.reply('GET', '/api/orders/o1', order({ status: 'shipped' }));
    expect(m.text('.ok-msg')).toBe('Mark as sent: done.');
    TestBed.resetTestingModule();
    const c = await mount(CustomerPage, { inputs: { id: 'cu-ann' } });
    adds('customer');
    await c.reply('GET', '/api/discount-profiles', []); await c.reply('GET', '/api/discounts', []); await c.reply('GET', '/api/customers/cu-ann', customerDetail());
    await c.click(button(c.el, 'Mark as sent'));
    expect((await c.reply('POST', '/api/addon-buttons/acme.parcel/sent', { message: 'Hello' })).request.body).toEqual({ ids: ['cu-ann'] });
    expect(c.text('.note-box')).toBe('Hello');
  });
  it('customers: the same', async () => {
    const m = await mount(Customers);
    await m.reply('GET', '/api/customers', [{ ...customers[0], ...values({ state: 'open' }) }, customers[1]]);
    adds('customer'); await m.settle();
    expect(column(m, 'State')).toEqual(['To be sent', '—']);
    await m.select('[data-filter="addon.acme.parcel.state"]', 'open');
    await m.click('input[aria-label="Select all customers shown"]');
    await m.click(button(m.el, 'Mark as sent'));
    expect((await m.reply('POST', '/api/addon-buttons/acme.parcel/sent', { message: 'ok' })).request.body).toEqual({ ids: ['cu-ann'] });
    expect(m.text('.ok-msg')).toBe('ok');
  });
  it('products: the server filters, and staff who can\'t edit can still select for a button', async () => {
    const m = await mount(Products, { routes: [{ path: '**', children: [] }], me: meFor(['catalog.view']) });
    adds('product');
    await m.reply('GET', '/api/categories', []);
    await m.reply('GET', /^\/api\/products\?/, page([{ ...products[0], ...values({ state: 'sent' }) }], { facets: facets() }));
    expect(column(m, 'State')).toEqual(['Sent']);
    await m.select('[data-filter="addon.acme.parcel.fast"]', 'yes');
    const r = await m.reply('GET', /^\/api\/products\?/, page([products[0]], { facets: facets() }));
    expect(r.request.params.get('addon.acme.parcel.fast')).toBe('yes');
    await m.click('input[aria-label="Select all on this page"]');
    await m.click(button(m.el, 'Mark as sent'));
    await m.reply('POST', '/api/addon-buttons/acme.parcel/sent', { message: 'Done with 1' });
    expect(m.text('.ok-msg')).toBe('Done with 1');
  });
  it('the start page has the cards', async () => {
    const m = await mount(StartPage), api = TestBed.inject(ApiService);
    api.addonPagesLoaded.set(true); await m.settle();
    expect(m.text()).toContain('Nothing here yet');
    api.addonPages.set([{ addon: 'acme.parcel', name: 'Acme Parcel', kind: 'card', id: 'todo', title: 'To send', on: null, version: 'v', url: '/api/addon-ui/t/ui/x.html' }, { addon: 'acme.parcel', name: 'Acme Parcel', kind: 'screen', id: 's', title: 'S', on: null, version: 'v', url: '/api/addon-ui/t/ui/y.html' }]);
    await m.settle();
    expect([m.all('iframe').length, m.text('.card h3')]).toEqual([1, 'To send']);
  });
});
