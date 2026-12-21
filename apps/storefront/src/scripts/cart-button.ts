import { all, api, el, showCount } from "./lib.ts";

/** "Add to cart" without leaving the page. */
export function addToCart() {
  for (const form of all("form[data-os-add]") as HTMLFormElement[]) {
    const note = el("p", { class: "os-added", role: "status" });
    form.append(note);
    form.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const button = form.querySelector("button")!, qty = Number(new FormData(form).get("qty") ?? 1);
      if (button.getAttribute("aria-busy") === "true") return;
      button.setAttribute("aria-busy", "true");
      try {
        const cart = await api<{ count: number }>("POST", "/api/shop/cart/items", { productId: form.dataset.osAdd, qty });
        showCount(cart.count);
        note.replaceChildren(`✓ ${qty > 1 ? `${qty} added` : "Added"} to your cart. `, el("a", { href: "/shop/cart" }, "View cart"));
      } catch (e) { note.replaceChildren((e as Error).message); }
      button.removeAttribute("aria-busy");
    });
  }
}
