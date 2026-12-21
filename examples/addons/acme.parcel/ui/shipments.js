const $ = (id) => document.getElementById(id);
const cell = (...c) => { const td = document.createElement("td"); td.append(...c); return td; };
const failed = (e) => { $("error").textContent = e.message; $("error").hidden = false; };

async function show() {
  $("error").hidden = true;
  const list = await openshop.call("listShipments", { state: $("state").value });
  $("rows").replaceChildren(...list.map((s) => {
    const tr = document.createElement("tr"), state = document.createElement("span"), go = document.createElement("button");
    state.className = `pill ${s.state === "cancelled" ? "bad" : s.state === "delivered" ? "ok" : "info"}`; state.textContent = s.state;
    go.className = "btn sm"; go.textContent = "Order"; go.onclick = () => openshop.openRecord("order", s.orderId);
    tr.append(cell(s.id), cell(s.to ?? ""), cell(state), cell(s.createdAt ? new Date(s.createdAt).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }) : ""), cell(go));
    return tr;
  }));
  if (!list.length) { const tr = document.createElement("tr"), td = cell("No shipments. They are created when orders are placed, or on an order's page under Delivery."); td.colSpan = 5; td.className = "muted"; tr.append(td); $("rows").append(tr); }
}
$("state").onchange = () => show().catch(failed);
$("track").onclick = async () => { $("track").disabled = true; try { const n = await openshop.call("trackAll"); $("note").textContent = `${n} looked up.`; await show(); } catch (e) { failed(e); } $("track").disabled = false; };
$("site").onclick = (e) => { e.preventDefault(); openshop.openLink("https://acme.example/tracking"); };
show().catch(failed);
