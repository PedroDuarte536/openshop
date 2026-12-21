// On every page of the shop: the visitor's own prices, "Add to cart", the number in the cart, filters and suggestions.
// Nothing is worked out here: the server decides every price, again when the order is placed.
import { addToCart } from "./cart-button.ts";
import { all, api, showCount } from "./lib.ts";
import { livePrices } from "./prices.ts";
import { liveFilters, personalResults, suggestions } from "./search.ts";

liveFilters();
// Only for pages that have some.
if (all("[data-os-block]").length) void import("./blocks.ts").then((b) => b.wakeBlocks());
suggestions();
addToCart();
// Prices first come from the visitor's own results (when they replace the page's), then for every card.
personalResults().catch((e) => console.warn("OpenShop: personal results unavailable", e)).then(livePrices).catch((e) => console.warn("OpenShop: prices unavailable", e));

if (all("[data-os-cart-count]").length) {
  try { const n = sessionStorage.getItem("os-cart"); if (n) showCount(Number(n)); } catch { /* storage can be switched off */ }
  api<{ count: number }>("GET", "/api/shop/cart/count").then((c) => showCount(c.count), () => undefined);
}
