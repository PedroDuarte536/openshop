// @ts-check
/* OpenShop: for addons' pages in the backoffice. Include it first:
 *   <link rel="stylesheet" href="/api/addon-ui/sdk.css"><script src="/api/addon-ui/sdk.js"></script>
 *
 *   const { record, selection, user } = await openshop.ready;   // the order, product or customer the panel is on; what was selected when a button opened the screen
 *   const list = await openshop.call("listShipments", { state }); // runs actions.listShipments(ctx, input, caller) on the server
 *   openshop.openRecord("order", id); openshop.openScreen("shipments"); openshop.openLink("https://…"); openshop.changed();
 */
(() => {
  "use strict";
  let next = 0;
  /** @type {Map<number, { ok: (v: any) => void, no: (e: Error) => void }>} */ const waiting = new Map();
  /** @type {(v: any) => void} */ let start = () => undefined;
  const ready = new Promise((ok) => { start = ok; });
  // The frame has no origin and doesn't know the backoffice's, so messages can't name one. They hold nothing secret:
  // what matters is checked by the backoffice and the server.
  /** @param {Record<string, unknown>} m */
  const send = (m) => parent.postMessage({ openshop: 1, ...m }, "*");

  addEventListener("message", (e) => {
    if (e.source !== parent || !e.data || e.data.openshop !== 1) return;
    const m = e.data;
    if (m.t === "init") return start(m.context);
    if (m.t !== "result") return;
    const w = waiting.get(m.id);
    waiting.delete(m.id);
    if (m.error) w?.no(new Error(m.error)); else w?.ok(m.value);
  });

  // The frame is as high as its contents.
  const height = () => send({ t: "height", height: Math.ceil(document.documentElement.getBoundingClientRect().height) });
  addEventListener("DOMContentLoaded", () => { new ResizeObserver(height).observe(document.documentElement); height(); send({ t: "ready" }); });

  const api = {
    ready,
    /** @param {string} action @param {unknown} [input] @returns {Promise<any>} */
    call: (action, input) => ready.then(() => new Promise((ok, no) => { const id = ++next; waiting.set(id, { ok, no }); send({ t: "call", id, action, input: input === undefined ? null : input }); })),
    /** Opens the page of an order, product or customer. @param {"order" | "product" | "customer"} type @param {string} id */
    openRecord: (type, id) => send({ t: "record", type, id }),
    /** Opens one of the addon's own screens. @param {string} id */
    openScreen: (id) => send({ t: "screen", id }),
    /** Offers a link to another site (the backoffice shows where it leads and opens it in a new tab). @param {string} url */
    openLink: (url) => send({ t: "link", url }),
    /** Something about the record changed: the page around the panel loads it again. */
    changed: () => send({ t: "changed" }),
  };
  Object.defineProperty(window, "openshop", { value: Object.freeze(api) });
})();
