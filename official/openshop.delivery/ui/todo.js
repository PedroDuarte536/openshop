$("all").onclick = () => openshop.openScreen("shipments");
openshop.call("todo").then(({ open, pickup, oldest }) => {
  const parts = [open && `${open} to send`, pickup && `${pickup} to pick up`].filter(Boolean);
  $("say").textContent = parts.length ? `${parts.join(", ")}. The oldest first:` : "Nothing to send. Well done!";
  $("rows").replaceChildren(...oldest.map((s) => make("tr", {}, make("td", {}, make("button", { className: "btn sm", onclick: () => openshop.openRecord("order", s.orderId) }, s.number), make("small", {}, when(s.createdAt))), make("td", {}, make("b", {}, s.name), make("small", {}, s.title)))));
  $("all").hidden = false;
}).catch((e) => { $("say").textContent = e.message; });
