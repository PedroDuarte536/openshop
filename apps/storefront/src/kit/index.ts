// What themes and addons' Astro components can use of the shop: import { Widget, Slot } from "openshop:shop";
export { default as Widget } from "./Widget.astro";
export { default as Slot } from "./Slot.astro";
export { default as Designed } from "./Designed.astro";
export type { PageData, Shop } from "../lib/data.ts";
/** A price as the shop writes it, from an amount such as 24.5. */
export const price = (amount: number, shop: { currency: { symbol: string } }) => `${shop.currency.symbol}${amount.toFixed(2)}`;
