let state = "open", data = { list: [], counts: {} };
/** Orders someone selected in the list of orders before coming here. */
let only = null;
const chosen = new Set();
const TABS = [["open", "To send"], ["sent", "Sent"], ["collected", "Collected"], ["cancelled", "Cancelled"], ["all", "All"]];
const failed = (e) => say("error", e.message);
const shown = () => { const q = $("q").value.trim().toLowerCase(); return data.list.filter((s) => !q || [s.number, s.name, s.city, s.postcode, s.tracking, ...s.items.map((i) => i.name)].some((t) => t?.toLowerCase().includes(q))); };
const picked = () => data.list.filter((s) => chosen.has(s.id));

function row(s) {
  const number = make("input", { value: s.tracking ?? "", placeholder: "Tracking number", "aria-label": `Tracking number for order ${s.number}` }), send = () => act(() => openshop.call("send", { id: s.id, tracking: number.value }));
  number.onkeydown = (e) => { if (e.key === "Enter") void send(); };
  return make("tr", { "data-order": s.number },
    make("td", {}, make("input", { type: "checkbox", checked: chosen.has(s.id), "aria-label": `Select order ${s.number}`, onchange: (e) => { if (e.target.checked) chosen.add(s.id); else chosen.delete(s.id); buttons(); } })),
    make("td", {}, make("button", { className: "btn sm", onclick: () => openshop.openRecord("order", s.orderId) }, s.number), make("small", {}, when(s.createdAt))),
    make("td", {}, make("b", {}, s.name), make("small", { className: "addr" }, s.pickup ? "" : s.address)),
    make("td", {}, s.title, make("small", {}, kilos(s.grams)), s.note && make("small", {}, `“${s.note}”`)),
    make("td", {}, s.items.map((i) => make("div", {}, `${i.qty} × ${i.name}`))),
    make("td", {}, pill(s), s.sentAt && make("small", {}, when(s.sentAt)),
      s.state === "open" && !s.pickup && make("div", { className: "track" }, number, make("button", { className: "btn sm primary", onclick: send }, "Sent")), s.state === "open" && s.pickup && make("div", {}, make("button", { className: "btn sm primary", onclick: () => act(() => openshop.call("collected", { id: s.id })) }, "Collected")),
      s.tracking && (s.trackingUrl ? make("div", {}, make("a", { href: "#", onclick: (e) => { e.preventDefault(); openshop.openLink(s.trackingUrl); } }, s.tracking)) : make("div", {}, s.tracking)),
      (s.state === "sent" || s.state === "collected") && make("div", {}, make("button", { className: "btn sm", onclick: () => act(() => openshop.call("reopen", { id: s.id })) }, "Undo"))));
}
function buttons() {
  const list = picked(), sendable = list.filter((s) => s.state === "open" && !s.pickup);
  for (const id of ["labels", "lists", "file"]) $(id).disabled = !list.length;
  $("sendall").disabled = !sendable.length;
  $("sendall").textContent = sendable.length ? `Mark ${sendable.length} as sent` : "Mark as sent";
  $("note").textContent = list.length ? `${list.length} selected` : "";
  $("all").checked = !!shown().length && shown().every((s) => chosen.has(s.id));
}
function draw() {
  $("only").hidden = !only; $("tabs").hidden = !!only;
  if (only) $("only").replaceChildren(`The ${only.length === 1 ? "order" : `${only.length} orders`} you selected. `, make("button", { className: "btn sm", onclick: () => { only = null; chosen.clear(); void load(); } }, "Show all shipments"));
  $("tabs").replaceChildren(...TABS.map(([v, t]) => make("button", { className: "btn sm", "aria-pressed": String(v === state), onclick: () => { state = v; chosen.clear(); void load(); } }, `${t}${v === "all" ? "" : ` ${data.counts[v] ?? 0}`}`)));
  const list = shown();
  $("rows").replaceChildren(...(list.length ? list.map(row) : [make("tr", {}, make("td", { colSpan: 6, className: "muted" }, data.list.length ? "Nothing matches." : state === "open" ? `Nothing to send.${data.ready ? "" : " Orders appear here as they come in. Enter your prices under “Delivery prices” so that customers can choose how they get theirs."}` : "None."))]));
  buttons();
}
async function load() { try { say("error", ""); data = await openshop.call("shipments", only ? { state: "all", orders: only } : { state }); for (const id of chosen) if (!data.list.some((s) => s.id === id)) chosen.delete(id); draw(); } catch (e) { failed(e); } }
async function act(fn) { try { await fn(); await load(); } catch (e) { await load(); failed(e); } }

$("q").oninput = draw;
$("all").onchange = (e) => { for (const s of shown()) if (e.target.checked) chosen.add(s.id); else chosen.delete(s.id); draw(); };
$("labels").onclick = () => toPaper(picked().filter((s) => !s.pickup).map((s) => labelOf(s, data.sender)));
$("lists").onclick = () => toPaper(picked().map(listOf));
$("sendall").onclick = () => act(async () => { for (const s of picked()) if (s.state === "open" && !s.pickup) await openshop.call("send", { id: s.id, tracking: "" }); });
$("file").onclick = () => {
  // A cell that starts like a formula would run in a spreadsheet.
  const cell = (v) => { const t = String(v ?? "").replace(/\r?\n/g, ", "); return `"${(/^[=+\-@\t]/.test(t) && !/^\+?[\d ()-]+$/.test(t) ? `'${t}` : t).replaceAll('"', '""')}"`; };
  const rows = [["order", "name", "phone", "address", "postcode", "town", "country", "service", "weight_kg", "note"], ...picked().map((s) => [s.number, s.name, s.phone, s.address, s.postcode, s.city, s.country, s.title, (s.grams / 1000).toFixed(2), s.note])];
  const a = make("a", { href: URL.createObjectURL(new Blob([`\uFEFF${rows.map((r) => r.map(cell).join(",")).join("\r\n")}\r\n`], { type: "text/csv" })), download: `shipments-${new Date().toISOString().slice(0, 10)}.csv` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
};
openshop.ready.then(async ({ selection }) => {
  only = selection?.type === "order" ? selection.ids : null;
  await load();
  if (only) { for (const s of data.list) chosen.add(s.id); draw(); }
});
