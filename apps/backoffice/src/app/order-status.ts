import { ApiService, Order } from './api.service';

export const ORDER_STATUSES = [{ v: 'pending', label: 'Pending' }, { v: 'paid', label: 'Paid' }, { v: 'shipped', label: 'Shipped' }, { v: 'cancelled', label: 'Cancelled' }];
export const orderStatusLabel = (v: string) => ORDER_STATUSES.find((s) => s.v === v)?.label ?? v;
/**
 * The statuses this member may choose (the server applies the same rule): Shipped needs "Mark orders as shipped",
 * Paid or Pending needs "Mark orders as paid", Cancelled needs "Cancel and reopen"; leaving Cancelled needs both.
 */
export function orderTargets(api: ApiService, o: Order) {
  const need = (to: string): boolean => {
    const forTarget = to === 'shipped' ? 'orders.fulfil' : to === 'cancelled' ? 'orders.cancel' : 'orders.payments';
    return api.can(forTarget) && (o.status !== 'cancelled' || to === 'cancelled' || api.can('orders.cancel'));
  };
  return ORDER_STATUSES.filter((s) => s.v === o.status || need(s.v));
}
