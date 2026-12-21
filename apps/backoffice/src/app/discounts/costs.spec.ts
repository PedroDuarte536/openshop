import { Costs } from './costs';
import { OfferGroupsPage } from './groups';
import { button, mount } from '../testing/harness';
import { cost, offer, offerGroups } from '../testing/fixtures';

describe('Costs', () => {
  it('lists what addons add, with options, offers and use, and joins two that are the same', async () => {
    const m = await mount(Costs);
    const shipping = cost({ tag: 'shipping', title: 'Shipping', addedBy: [], lastAddedBy: 'Old Carrier', options: [], last30: { orders: 0, amount: 0, given: 0 }, offers: [{ id: 'd1', name: 'Free shipping', state: 'running', resting: true }] });
    await m.reply('GET', '/api/costs', [cost(), shipping]);
    const row = (tag: string) => m.text(`tr[data-cost="${tag}"]`).replace(/\s+/g, ' ');
    expect(row('delivery')).toContain('Acme Parcel');
    expect(row('delivery')).toContain('2 orders, offers took off €5.90');
    expect(row('delivery.express')).toContain('Not offered now');
    expect(row('shipping')).toContain('Nothing now (last: Old Carrier)');
    expect(row('shipping')).toContain('Free shipping (resting)');
    await m.select('select[aria-label="Shipping counts as"]', 'delivery');
    expect((await m.reply('PUT', '/api/costs/shipping', [cost(), { ...shipping, joinedTo: 'delivery' }])).request.body).toEqual({ joinedTo: 'delivery' });
  });
  it('says what to do when there are none', async () => {
    const m = await mount(Costs);
    await m.reply('GET', '/api/costs', []);
    expect(m.text('.empty-state')).toContain('No costs yet');
  });
});

describe('Only one of these', () => {
  it('makes, changes and deletes groups, and warns when carts could have too many combinations', async () => {
    const m = await mount(OfferGroupsPage);
    await m.reply('GET', '/api/offer-groups', offerGroups({ combinations: { worst: 257, most: 256 } }));
    await m.reply('GET', '/api/discounts', [offer({ name: 'Newsletter' }, { id: 'd-a' }), offer({ name: 'Welcome' }, { id: 'd-b' }), offer({ name: 'Old' }, { id: 'd-c', status: 'archived' })]);
    expect(m.text('.banner')).toContain('more than 256 combinations');
    await m.click(button(m.el, 'Change'));
    expect(m.all('.picks label').map((l) => [l.textContent!.trim().split(' ')[0], l.querySelector('input')!.checked])).toEqual([['Newsletter', true], ['Welcome', false]]);
    await m.check(m.all('.picks input')[1], true);
    await m.click(button(m.el, 'Save group'));
    expect((await m.reply('PUT', '/api/offer-groups/g1', offerGroups())).request.body).toEqual({ name: 'One thank-you per order', discountIds: ['d-a', 'd-b'], version: 1 });
    expect(m.el.querySelector('form')).toBeNull();
    await m.click(button(m.el, '+ New group'));
    await m.type('input[name=name]', 'Sale or code');
    await m.click(button(m.el, 'Create group'));
    await m.reply('POST', '/api/offer-groups', { error: 'No' }, 400);
    expect(m.text('[role=alert]')).toBe('No');
    await m.click(button(m.el, 'Delete'));
    await m.click(button(m.el, 'Click to confirm'));
    await m.reply('DELETE', '/api/offer-groups/g1', offerGroups({ items: [] }));
    expect(m.text('.empty-state')).toContain('No groups yet');
  });
});
