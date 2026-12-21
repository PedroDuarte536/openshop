// The panel on the page of an order.
const act = async (action, input) => { say("error", ""); try { await openshop.call(action, input); openshop.changed(); await show(); } catch (e) { say("error", e.message); } };
async function show() {
  const s = await openshop.call("shipment"), button = (text, fn, cls = "btn sm") => make("button", { className: cls, onclick: fn }, text);
  $("out").className = "";
  if (!s) return $("out").replaceChildren(make("p", {}, "There is no shipment for this order. That is normal for orders from before this addon was installed, or while it was off."), button("Create it", () => act("createShipment"), "btn primary"));
  const number = make("input", { value: s.tracking ?? "", placeholder: "Tracking number", "aria-label": "Tracking number" });
  return $("out").replaceChildren(...[
    make("p", { className: "row" }, pill(s), make("b", {}, s.title), make("span", { className: "muted" }, [kilos(s.grams), s.sentAt && when(s.sentAt)].filter(Boolean).join(" · "))), s.note && make("p", {}, `Note from the customer: “${s.note}”`),
    s.trackingUrl && make("p", {}, "Tracking: ", make("a", { href: "#", onclick: (e) => { e.preventDefault(); openshop.openLink(s.trackingUrl); } }, s.tracking)),
    make("div", { className: "row" }, ...[
      !s.pickup && (s.state === "open" || s.state === "sent") && number, !s.pickup && s.state === "open" && button("Sent", () => act("send", { id: s.id, tracking: number.value }), "btn sm primary"), !s.pickup && s.state === "sent" && button("Save the number", () => act("send", { id: s.id, tracking: number.value })),
      s.pickup && s.state === "open" && button("Collected", () => act("collected", { id: s.id }), "btn sm primary"), (s.state === "sent" || s.state === "collected") && button("Undo", () => act("reopen", { id: s.id })),
      s.state !== "cancelled" && !s.pickup && button("Print the label", () => toPaper([labelOf(s, "")])), s.state !== "cancelled" && button("Print the packing list", () => toPaper([listOf(s)])),
    ].filter(Boolean)),
  ].filter(Boolean));
}
show().catch((e) => { $("out").textContent = ""; say("error", e.message); });
