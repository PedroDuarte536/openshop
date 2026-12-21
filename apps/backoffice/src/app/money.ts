import { Pipe, PipeTransform, signal } from '@angular/core';

/** The shop's currency symbol. It comes with the signed-in person's permissions, before any screen is shown. */
export const currency = signal('€');
export const money = (n: number, digits = 2) => `${n < 0 ? '−' : ''}${currency()}${Math.abs(n).toFixed(digits)}`;

@Pipe({ name: 'money' })
export class MoneyPipe implements PipeTransform { transform = (n: number | null | undefined) => money(n ?? 0); }
