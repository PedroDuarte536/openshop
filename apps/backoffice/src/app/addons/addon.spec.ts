import { AddonPage } from './addon';
import { button, mount } from '../testing/harness';
import type { AddonField, AddonSettings, AddonView } from '../api.service';

const addon = (over: Partial<AddonView> = {}): AddonView => ({
  id: 'acme.parcel', manifest: { id: 'acme.parcel', type: 'extension', name: 'Acme Parcel', version: '1.0.0', developer: { name: 'Acme' }, openshop: '^0.2.0', events: ['order.placed'] }, status: 'on', edited: false, enabled: true, missing: [], hasSettings: true, failedEvents: 0,
  source: 'zip', fingerprint: 'f', files: 1, bytes: 1, capabilities: [{ id: 'data:orders.read', label: 'Read orders', risk: 'x' }], acceptedRisks: [], dependencies: [], installedAt: '2026-06-01T10:00:00Z', updatedAt: '2026-06-01T10:00:00Z',
  storage: { collections: [{ name: 'shipments', count: 3 }], fields: [{ record: 'order', title: 'Shipment' }] }, ...over,
});
const f = (key: string, type: AddonField['type'], over: Partial<AddonField> = {}): AddonField => ({ key, title: key, help: null, required: false, type, ...over });
const opts = [{ value: 'PT', label: 'Portugal' }, { value: 'ES', label: 'Spain' }];
const settings = (over: Partial<AddonSettings> = {}): AddonSettings => ({
  id: 'acme.parcel', name: 'Acme Parcel', version: 3, values: { sender: 'a@b.io', price: 4.5, live: true, countries: ['PT'], zones: [{ country: 'PT', price: 3 }] }, secrets: { apiKey: { set: true, usable: true, at: '2026-06-01T10:00:00Z' }, other: { set: false, usable: false, at: null } },
  fields: [f('apiKey', 'secret', { required: true }), f('other', 'secret'), f('sender', 'email'), f('price', 'number'), f('live', 'boolean'), f('mode', 'choice', { options: opts }), f('note', 'multiline'), f('countries', 'choices', { options: opts }),
    f('zones', 'table', { maxItems: 2, columns: [f('country', 'choice', { options: opts, required: true }), f('price', 'number'), f('fast', 'boolean'), f('label', 'text')] })], ...over,
});
const events = { counts: { pending: 1, done: 2, failed: 1 }, items: [
  { id: 'e1', type: 'order.placed', at: '2026-06-01T10:00:00Z', state: 'failed' as const, attempts: 8, nextAt: '', error: 'Acme answered 500', data: { orderId: 'abcdefgh-1' } },
  { id: 'e2', type: 'order.status_changed', at: '2026-06-01T10:00:00Z', state: 'pending' as const, attempts: 1, nextAt: '2026-06-01T10:01:00Z', error: 'slow', data: { orderId: 'x', from: 'paid', to: 'shipped' } },
  { id: 'e3', type: 'product.changed', at: '2026-06-01T10:00:00Z', state: 'done' as const, attempts: 1, nextAt: '', error: null, data: { productIds: ['a', 'b'] } },
] };
const A = '/api/addons/acme.parcel';
async function setup(a = addon(), s: AddonSettings | null = settings(), ev: unknown = events) {
  const m = await mount(AddonPage, { inputs: { id: 'acme.parcel' } });
  const refresh = async (x = a) => { await m.replyAll('GET', `${A}/events`, ev); await m.replyAll('GET', `${A}/log`, { items: [{ id: 'l1', at: '2026-06-01T10:00:00Z', level: 'error', source: 'openshop', message: 'order.placed failed' }] }); await m.replyAll('GET', A, x); };
  await m.reply('GET', A, a);
  await refresh();
  if (s) await m.reply('GET', `${A}/settings`, s);
  return { ...m, refresh };
}
const saved = (over: Partial<AddonView> = {}, notice: string | null = null) => ({ settings: settings({ version: 4 }), addon: addon(over), notice });

describe('Addon page', () => {
  it('draws every kind of setting and sends only what was entered; saved secrets are never shown or sent back', async () => {
    const m = await setup();
    expect(m.all('input[type=password]').length).toBe(1); // only the one that isn't set
    expect(m.text('app-addon-settings')).toContain('Saved');
    await m.type('input[name="sender"]', 'c@d.io');
    await m.type('input[name="price"]', '');
    await m.check('input[name="live"]', false);
    await m.check('input[name="countries.ES"]', true);
    await m.click(button(m.el, '+ Add a row'));
    expect((button(m.el, '+ Add a row') as HTMLButtonElement).disabled).toBe(true);
    await m.type('input[name="zones1price"]', '7.25');
    await m.click(button(m.el, 'Save settings'));
    const r = await m.reply('PUT', `${A}/settings`, saved());
    expect(r.request.body).toEqual({ version: 3, secrets: {}, values: { sender: 'c@d.io', live: false, countries: ['PT', 'ES'], zones: [{ country: 'PT', price: 3 }, { price: 7.25 }] } });
    expect(m.text('.ok-msg')).toContain('Settings saved.');
  });

  it('a secret can be replaced or removed', async () => {
    const optional = settings({ fields: [f('apiKey', 'secret'), f('other', 'secret')], values: {} });
    const m = await setup(addon(), optional);
    await m.click(button(m.el, 'Replace'));
    await m.type('input[name="apiKey"]', 'sk_new');
    await m.click(button(m.el, 'Save settings'));
    expect((await m.reply('PUT', `${A}/settings`, { ...saved(), settings: optional })).request.body.secrets).toEqual({ apiKey: 'sk_new' });
    await m.refresh();
    const remove = () => m.all('app-addon-settings button').find((b) => b.textContent!.trim() === 'Remove')!;
    await m.click(remove());
    expect(m.text('app-addon-settings')).toContain('Will be removed');
    await m.click(button(m.el, 'Keep it'));
    await m.click(remove());
    await m.click(button(m.el, 'Save settings'));
    expect((await m.reply('PUT', `${A}/settings`, saved())).request.body.secrets).toEqual({ apiKey: null });
  });

  it('says what is wrong at each field, also in tables; what the addon refuses can be saved anyway', async () => {
    const m = await setup();
    await m.click(button(m.el, 'Save settings'));
    await m.reply('PUT', `${A}/settings`, { error: 'Please fix the highlighted fields.', code: 'invalid', fields: [{ field: 'sender', message: 'must be an email address' }, { field: 'zones.0.country', message: 'is required' }] }, 400);
    expect(m.all('.ferr').map((e) => e.textContent)).toEqual(['must be an email address', 'is required']);
    expect(() => button(m.el, 'Save anyway')).toThrow();
    await m.click(button(m.el, 'Save settings'));
    await m.reply('PUT', `${A}/settings`, { error: "Acme Parcel says: this key isn't valid", code: 'refused_by_addon' }, 422);
    expect(m.text('.alert')).toContain("this key isn't valid");
    await m.click(button(m.el, 'Save anyway'));
    expect((await m.reply('PUT', `${A}/settings`, saved({ status: 'off', enabled: false }, 'It stays off. Acme Parcel says: no'))).request.body.skipCheck).toBe(true);
    expect(m.text('.alert.warn')).toContain('It stays off');
  });

  it('a secret from another server has to be typed again', async () => {
    const m = await setup(addon({ status: 'waiting', missing: ['apiKey'] }), settings({ secrets: { apiKey: { set: true, usable: false, at: '2026-06-01T10:00:00Z' }, other: { set: false, usable: false, at: null } } }));
    expect(m.text()).toContain('Needs settings');
    expect(m.text('app-addon-settings')).toContain("can't be opened here");
  });

  it('turning on and off, starting again after crashes, and what the addon says about it', async () => {
    const m = await setup(addon({ status: 'halted', halted: { at: '', reason: 'Error: boom' } }));
    expect(m.text('.note-box')).toContain('Error: boom');
    await m.click(button(m.el, 'Start again'));
    await m.reply('POST', `${A}/enable`, { addon: addon(), notice: null });
    await m.refresh(addon());
    await m.click(button(m.el, 'Turn off'));
    await m.reply('POST', `${A}/disable`, { addon: addon({ status: 'off', enabled: false }), notice: 'It is off now. Acme Parcel says: no answer' });
    expect(m.text('.alert.warn')).toContain('no answer');
    await m.refresh(addon({ status: 'off', enabled: false }));
    await m.click(button(m.el, 'Turn on'));
    await m.reply('POST', `${A}/enable`, { error: "npm isn't there" }, 500);
    expect(m.text('.alert')).toContain("npm isn't there");
  });

  it('shows what it has been doing and lets the owner try failed events again', async () => {
    const m = await setup();
    for (const t of ['2 handled · 1 waiting · 1 failed', 'New order', 'Order abcdefgh', 'Acme answered 500', 'paid → shipped', 'Will try again', '2 products', 'order.placed failed', 'shipments: 3', '“Shipment” on orders']) expect(m.text()).toContain(t);
    await m.click(button(m.el, 'Try again now'));
    await m.reply('POST', `${A}/events/retry`, { retried: 1 });
  });

  it('offers that would rest without it, and places in the shop', async () => {
    const shop = { blocks: [{ id: 'stars', title: 'Stars' }, { id: 'note', title: 'Note' }], slots: [{ slot: 'product.after-buy', block: 'stars' }] };
    const a = addon({ offers: [{ id: 'd1', name: 'Free delivery', active: true }, { id: 'd2', name: 'Old', active: false }] }), m = await setup({ ...a, manifest: { ...a.manifest, storefront: shop } });
    expect(m.text('.danger-zone')).toContain('These offers are on costs that only Acme Parcel adds. Without it, they rest');
    await m.click(button(m.el, 'Pause it now'));
    await m.reply('POST', '/api/discounts/d1/pause', {});
    await m.refresh({ ...a, offers: [], manifest: { ...a.manifest, storefront: shop } });
    expect(m.text('.danger-zone')).not.toContain('rest');
    expect(m.text()).toContain('On product pages, under “Add to cart”');
    expect(m.text()).toContain('under “From addons”: Stars, Note.');
    await m.check('input[type=checkbox]:checked', false).catch(() => undefined);
    m.cmp.toggleSlot('product.after-buy/stars');
    expect((await m.reply('PUT', `${A}/slots`, { ...a, slotsOff: ['product.after-buy/stars'] })).request.body).toEqual({ off: ['product.after-buy/stars'] });
  });
  it('removing asks twice, keeps the data unless told otherwise, and reports back on the list', async () => {
    for (const erase of [false, true]) {
      const m = await setup();
      const go = vi.spyOn(m.router, 'navigate').mockResolvedValue(true);
      if (erase) await m.check('input[name="erase"]', true);
      await m.click([...m.el.querySelectorAll<HTMLElement>('.danger-zone button')][0]);
      await m.click(button(m.el, erase ? 'Click to remove it and erase its data' : 'Click to confirm'));
      await m.reply('DELETE', erase ? `${A}?eraseData=true` : A, { notice: 'clean-up failed' });
      expect(go.mock.calls[0][1]).toEqual({ state: { done: `Acme Parcel was removed${erase ? ' and its data erased' : ''}.`, notice: 'clean-up failed' } });
      const { TestBed } = await import('@angular/core/testing');
      TestBed.resetTestingModule();
    }
  });

  it("an address of an addon that isn't installed says so", async () => {
    const m = await mount(AddonPage, { inputs: { id: 'no.such' } });
    await m.reply('GET', '/api/addons/no.such', { error: 'not found' }, 404);
    expect(m.text()).toContain("This addon isn't installed.");
  });

  it('each thing it adds to the screens of the backoffice can be turned off', async () => {
    const a = addon({ slotsOff: ['card/todo'], places: [{ key: 'button/print', title: 'Print labels', where: 'A button for orders' }, { key: 'card/todo', title: 'To send', where: 'On the start page' }] });
    const m = await setup(a);
    expect((m.el.querySelector('input[name="card/todo"]') as HTMLInputElement).checked).toBe(false);
    await m.check('input[name="button/print"]', false);
    expect((await m.reply('PUT', `${A}/slots`, { ...a, slotsOff: ['card/todo', 'button/print'] })).request.body).toEqual({ off: ['card/todo', 'button/print'] });
    expect(await m.replyAll('GET', '/api/addon-views', { views: [] })).toBe(1);
  });
  it('a database leads to the page where the shop chooses one', async () => {
    const m = await setup(addon({ manifest: { ...addon().manifest, type: 'database' }, hasSettings: false }), null);
    expect(m.text()).toContain('Your shop keeps everything in it.');
    expect(m.all('header button').length).toBe(0);
  });
});
