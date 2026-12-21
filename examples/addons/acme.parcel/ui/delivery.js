const out = document.getElementById("out"), error = document.getElementById("error");
const el = (tag, props = {}, ...children) => { const e = Object.assign(document.createElement(tag), props); e.append(...children); return e; };

async function show() {
  const d = await openshop.call("delivery");
  const button = (label, action, className = "btn") => el("button", { className, onclick: (e) => act(e.target, action) }, label);
  const weight = el("p", { className: "muted" }, d.grams ? `Weight: ${d.grams} g` : "Weight unknown: a product in this order has no weight yet.");
  if (d.shipmentId && d.state !== "cancelled") out.replaceChildren(el("p", { className: "row" }, el("b", {}, d.shipmentId), el("span", { className: "pill ok" }, d.state)), weight, button("Cancel this shipment", "cancelShipment", "btn danger"));
  else if (d.state === "cancelled") out.replaceChildren(el("p", { className: "row" }, el("b", {}, d.shipmentId), el("span", { className: "pill bad" }, "cancelled")));
  else if (d.cancelled) out.replaceChildren(el("p", { className: "muted" }, "The order was cancelled, so there is nothing to send."));
  else out.replaceChildren(el("p", {}, "Acme has no shipment for this order. That is normal for orders placed before Acme Parcel was installed, or while it was off."), weight, button("Create the shipment now", "createShipment", "btn primary"));
}
async function act(button, action) {
  button.disabled = true; error.hidden = true;
  try { await openshop.call(action); openshop.changed(); await show(); }
  catch (e) { error.textContent = e.message; error.hidden = false; button.disabled = false; }
}
show().catch((e) => { out.textContent = ""; error.textContent = e.message; error.hidden = false; });
