// Blocks of addons that do something in the browser. Their code is downloaded when a visitor gets near them.
import { hydrate, mount, unmount } from "svelte";
import { blocks } from "../addons/blocks-browser.ts";
import { all, api, money } from "./lib.ts";

/** What a block gets besides its settings and the page: prices in words, and its own addon's shopActions. */
const shopFor = (id: string) => ({
  money,
  call: async (action: string, input?: unknown) => (await api("POST", `/api/shop/addons/${id.split("/")[0]}/${encodeURIComponent(action)}`, { input: input ?? null })).value,
});
export interface BlockProps { settings: Record<string, unknown>; page: Record<string, unknown> }

/** Returns how to stop it. A block that fails leaves the rest of the page alone. */
export function startBlock(el: HTMLElement, id: string, props: BlockProps, drawn = false): () => void {
  const b = blocks[id];
  let stop: (() => void) | undefined, gone = false;
  b?.load().then((m) => {
    if (gone) return;
    const full = { ...props, shop: shopFor(id) };
    if (b.kind === "js") { const end = m.default(el, full); if (typeof end === "function") stop = end; return; }
    const c = (drawn ? hydrate : mount)(m.default, { target: el, props: full });
    stop = () => void unmount(c);
  }).catch((e) => console.warn(`OpenShop: the block ${id} doesn't work`, e));
  return () => { gone = true; stop?.(); };
}

export function wakeBlocks() {
  const start = (el: HTMLElement) => startBlock(el, el.dataset.osBlock!, JSON.parse(el.dataset.osProps ?? "{}"), "osDrawn" in el.dataset);
  const near = new IntersectionObserver((seen) => { for (const s of seen) if (s.isIntersecting) { near.unobserve(s.target); start(s.target as HTMLElement); } }, { rootMargin: "300px" });
  // An empty element has no size to come near to.
  for (const el of all("[data-os-block]")) if (el.childElementCount) near.observe(el); else start(el);
}
