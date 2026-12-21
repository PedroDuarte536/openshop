import { ShopSettings } from './shop-settings';
import { mount, button } from './testing/harness';
import { settings } from './testing/fixtures';

const choices = {
  currencies: [{ code: 'EUR', name: 'Euro' }, { code: 'GBP', name: 'British Pound' }], countries: [{ code: 'FR', name: 'France' }, { code: 'PT', name: 'Portugal' }],
  checkoutAddons: [{ id: 'acme.parcel', name: 'Acme Parcel', steps: [{ id: 'd', title: 'Delivery', replaces: null }], charges: [{ kind: 'delivery', title: 'Delivery' }] }, { id: 'x.y', name: 'Pickup', steps: [{ id: 'p', title: 'Where', replaces: 'address' }], charges: [] }],
};

describe('Shop and checkout settings', () => {
  const setup = async (s = settings()) => { const m = await mount(ShopSettings, { inputs: { s } }); await m.reply('GET', '/api/settings/choices', choices); return m; };
  it('saves name and currency, and says that nothing is converted', async () => {
    const m = await setup(), save = () => button(m.el, 'Save') as HTMLButtonElement;
    expect(save().disabled).toBe(true);
    m.cmp.cur = 'GBP'; await m.type('input[name=name]', 'Dune');
    expect(m.text()).toContain('€10 becomes 10 GBP');
    await m.click(save());
    expect((await m.reply('PATCH', '/api/settings', settings({ name: 'Dune' }))).request.body).toEqual({ name: 'Dune', currency: 'GBP' });
    expect(m.text('[role=status]')).toContain('pages are being updated');
    await m.click(save());
    await m.reply('PATCH', '/api/settings', { fields: [{ field: 'currency', message: 'unknown currency' }] }, 400);
    expect(m.text('[role=alert]')).toBe('unknown currency');
  });
  it('limits the countries, one by one, and back to everywhere', async () => {
    const m = await setup();
    expect(m.el.querySelector('select.add')).toBeNull();
    await m.click(m.all('input[type=radio]')[1]);
    expect(m.text()).toContain('Nothing chosen yet');
    await m.select('select.add', 'PT');
    expect((await m.reply('PATCH', '/api/settings', {})).request.body).toEqual({ checkout: { countries: ['PT'] } });
    m.fixture.componentRef.setInput('s', settings({ checkout: { countries: ['PT', 'FR'], unavailable: {} } })); await m.settle();
    expect(m.all('.chip').map((c) => c.textContent!.replace('✕', ''))).toEqual(['Portugal', 'France']);
    await m.click(m.all('.chip button')[0]);
    expect((await m.reply('PATCH', '/api/settings', {})).request.body).toEqual({ checkout: { countries: ['FR'] } });
    await m.click(m.all('input[type=radio]')[0]);
    expect((await m.reply('PATCH', '/api/settings', {})).request.body).toEqual({ checkout: { countries: [] } });
  });
  it('says what addons do in the checkout and what happens without them', async () => {
    const m = await setup(settings({ checkout: { countries: [], unavailable: { 'x.y': 'skip' } } }));
    expect(m.all('.inco').map((x) => x.querySelector('.cell-sub')!.textContent)).toEqual(['Step: "Delivery" · Adds to the total: Delivery', 'Step: "Where" instead of the delivery address']);
    await m.select('.inco select', 'skip');
    expect((await m.reply('PATCH', '/api/settings', {})).request.body).toEqual({ checkout: { unavailable: { 'x.y': 'skip', 'acme.parcel': 'skip' } } });
  });
});
