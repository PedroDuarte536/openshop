import { ProductEditor } from './editor';
import { button, mount } from '../testing/harness';

const FIELDS = [{ addon: 'acme.parcel', name: 'Acme Parcel', fields: [{ key: 'weight', title: 'Weight (g)', help: null, required: false, type: 'integer', editable: true }, { key: 'fragile', title: 'Fragile', help: null, required: false, type: 'boolean', editable: true }, { key: 'code', title: 'Carrier code', help: null, required: false, type: 'text', editable: false }] }];
async function setup() {
  const m = await mount(ProductEditor, { inputs: { productId: 'p1', categories: [] } });
  await m.replyAll('GET', /limits/, { importMaxMb: 1, importMaxRows: 1, uploadMaxMb: 5 });
  await m.replyAll('GET', /attributes/, []);
  await m.reply('GET', '/api/product-addon-fields', FIELDS);
  await m.reply('GET', '/api/products/p1', { id: 'p1', name: 'Mug', price: 10, stock: 1, active: true, version: 3, addonValues: { 'acme.parcel': { weight: 400, code: 'C-9' } } });
  return m;
}
describe("Addons' values in the product editor", () => {
  it('are edited with the product and sent in the same save; what the addon keeps for itself is only shown', async () => {
    const m = await setup();
    expect(m.text('.drawer')).toContain('Carrier code: C-9');
    expect(m.el.querySelector<HTMLInputElement>('input[name="acme.parcel.weight"]')!.value).toBe('400');
    await m.type('input[name="acme.parcel.weight"]', '650');
    await m.click(button(m.el, 'Save changes'));
    expect((await m.reply('PATCH', '/api/products/p1', {})).request.body).toMatchObject({ version: 3, addonValues: { 'acme.parcel': { weight: 650 } } });
  });
  it('an emptied value is removed; a refused one is named in words', async () => {
    const m = await setup();
    await m.type('input[name="acme.parcel.weight"]', '');
    await m.click(button(m.el, 'Save changes'));
    expect((await m.reply('PATCH', '/api/products/p1', { error: 'Please fix', fields: [{ field: 'addonValues.acme.parcel.weight', message: 'must be at least 1' }] }, 400)).request.body.addonValues).toEqual({ 'acme.parcel': { weight: null } });
    expect(m.text('.alert')).toContain('Acme Parcel, Weight (g): must be at least 1');
    expect(m.text('.ferr')).toBe('must be at least 1');
  });
});
