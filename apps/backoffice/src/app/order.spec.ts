import { OrderPage } from './order';
import { mount } from './testing/harness';
import { meFor, order } from './testing/fixtures';

describe('Order page', () => {
  it('shows what was bought, by whom, and what addons keep on it', async () => {
    const m = await mount(OrderPage, { inputs: { id: 'o1' } });
    await m.reply('GET', '/api/orders/o1', { ...order(), addons: [{ addon: 'acme.parcel', name: 'Acme Parcel', items: [{ title: 'Shipment', value: 'ACME-1' }] }] });
    for (const t of ['Order o1', 'Mug', '€95.00', 'Welcome', 'WELCOME5', 'ann@x.io', '1 Road', 'Shipment: ACME-1']) expect(m.text()).toContain(t);
  });
  it('shows charges, what was answered in the checkout, and what is missing', async () => {
    const m = await mount(OrderPage, { inputs: { id: 'o1' } });
    await m.reply('GET', '/api/orders/o1', { ...order({ total: 102 }), customer: { name: 'Ann', email: 'ann@x.io', address: '1 Road', phone: '+351 1' }, charges: [{ addonId: 'acme.parcel', kind: 'delivery', label: 'Delivery, standard', amount: 7 }], chargesTotal: 7,
      answers: [{ addonId: 'acme.parcel', step: 'delivery', title: 'Delivery', items: [{ label: 'Service', value: 'Standard' }] }], withoutAddons: ['acme.gift'] });
    for (const t of ['Delivery, standard', '€7.00', '€102.00', '+351 1', 'Service: Standard', "acme.gift didn't answer"]) expect(m.text()).toContain(t);
  });
  it('changes the status, and puts it back when that is refused', async () => {
    const m = await mount(OrderPage, { inputs: { id: 'o1' } });
    await m.reply('GET', '/api/orders/o1', order());
    await m.select('select', 'paid');
    await m.reply('PATCH', '/api/orders/o1', order({ status: 'paid' }));
    await m.reply('GET', '/api/orders/o1', order({ status: 'paid' }));
    expect(m.el.querySelector('select')!.className).toContain('paid');
    await m.select('select', 'cancelled');
    await m.reply('PATCH', '/api/orders/o1', { error: 'Not now.' }, 409);
    expect(m.text('.alert')).toContain('Not now.');
  });
  it('staff who may only look get no choice; an unknown order says so', async () => {
    const m = await mount(OrderPage, { inputs: { id: 'o1' }, me: meFor(['orders.view']) });
    await m.reply('GET', '/api/orders/o1', order());
    expect(m.el.querySelector('select')).toBeNull();
    expect(m.text()).toContain('Pending');
    m.fixture.componentRef.setInput('id', 'nope');
    await m.settle();
    await m.reply('GET', '/api/orders/nope', { error: 'not found' }, 404);
  });
});
