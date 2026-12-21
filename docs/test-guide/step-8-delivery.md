# Step 8: the delivery addon, end to end

OpenShop's own addon for shops that send parcels themselves: your prices by country, weight, value or pieces, places to pick
up, labels, packing lists, tracking numbers. It uses what the earlier steps built: checkout steps, product values, screens,
offers on costs, blocks. About 30 minutes. Every row was done in a real browser before you got this.

**Windows:** backoffice http://localhost:4200 (`owner@demo.test` / `demo-owner-2026`), shop http://localhost:3000.
**Start fresh:** in a terminal, `~/.cache/openshop-demo/run.sh reset`, then reload the windows.

## A. Install and enter prices

| # | Do | You should see |
|---|---|---|
| A1 | **Addons** → install `docs/test-guide/addons/13-openshop.delivery-1.1.0.zip` | Three risks to tick (orders, and its parts in the shop). Then **On**, and new entries in the menu: **Shipments** and **Delivery prices** (and **Start**, see step 9a) |
| A2 | Shop: order anything | No step *Delivery* yet: without prices, nobody is asked |
| A3 | **Delivery prices**. In *Start with the usual*: Portugal, standard `4.90`, express `9.90`, every other country `14.90`. **Fill in** | Two ways to deliver, two zones with prices |
| A4 | In the zone *Portugal*, *Standard*: *up to* `2` costs `4.90`. **+ Another price**: *up to* empty, costs `8.90` | |
| A5 | *Express*: *up to* `5` costs `9.90` | |
| A6 | **+ Add a zone**: name `Islands`, add the country Portugal, *only these postcodes* `9*`. *Standard* **+ Price** `12.50`, below it `7 to 10 days` | |
| A7 | *Ways to deliver* → *Standard* → tracking address `https://carrier.example/track/{number}` | |
| A8 | **+ Add a place**: `Studio`, `Rua das Flores 12, Lisbon`, `Mon to Fri 10–18`. *Your address, for labels*: yours. **Save** | *Saved. The checkout uses it now.* |
| A9 | *Try it out*: Portugal, postcode `1200-001`, weight `1`, **Show**. Then weight `3`, then `6`, then postcode `9500-321`, then country *Brazil* | 4.90 and 9.90 · 8.90 and 9.90 · 8.90 only (too heavy for express) · 12.50 · 14.90. Always also *Pick up: Studio* |

**Edge: mistakes.** Remove all prices of *Islands* and **Save**: *Islands has no prices. Enter one, or remove the zone*. Reload
the page without saving: your last saved version is back.

## B. Products

| # | Do | You should see |
|---|---|---|
| B1 | **Products** → *Stoneware Bowl* → **Edit**, *Delivery* at the bottom: weight `900`, **Save** | |
| B2 | *Serving Platter*: weight `2500`, extra delivery cost `3`, **Save** | |
| B3 | *Moon Vase*: *Can't be sent, only picked up* **Yes**, **Save** | |
| B4 | **Products** → **Export** → **Spreadsheet (CSV)** | The CSV has the columns of the addon: weights can be filled in with a product file too |

## C. In the shop

| # | Do | You should see |
|---|---|---|
| C1 | *Stoneware Bowl* | Under the button: *Delivery to Portugal*, Standard €4.90, Express €9.90, and where to pick it up |
| C2 | *Moon Vase* | *Only to pick up* |
| C3 | 2 × *Stoneware Bowl* in the cart, **Checkout**, address `Rua do Sol 3`, `1200-001`, `Lisbon` | Standard €4.90 (1.8 kg), Express €9.90, Pick up: Studio, Free |
| C4 | Change the address to postcode `9500-321`, `Ponta Delgada` | Only Standard €12.50, *7 to 10 days*, and pick up |
| C5 | Change it to **Brazil** | €14.90, *5 to 10 days* |
| C6 | Back to Lisbon. Add 1 × *Serving Platter* to the cart, checkout again | 4.3 kg: Standard €11.90 (8.90 + 3.00 extra), Express €12.90 |
| C7 | Add *Moon Vase*, checkout again | Only *Pick up*, and why: *Moon Vase can't be sent…* |
| C8 | Remove vase and platter. Standard, note `Ring twice`, place the order | €80.90. The order's page: **We are packing your order.** Keep this window |
| C9 | A second order (private window): *Moon Vase*, **Pick up: Studio** | €68.00 (with *Vase lovers* €57.80), *Pick up: Studio* and the address |
| C10 | A third: *Linen Mug*, address in Spain | €14.90 for delivery |

## D. Packing and sending

| # | Do | You should see |
|---|---|---|
| D1 | **Shipments** | *To send 3* (4 with the order from A2), the oldest first: address, how, weight, note, contents |
| D2 | Tick two, **Print packing lists** | Your browser's print window: one page per order, with boxes to tick |
| D3 | **Print labels** | One label per parcel: your address, theirs, the note, a barcode with the order number. Not for what is picked up. (Cancel, or save as PDF) |
| D4 | **Download for your carrier (CSV)** | A file that carriers' websites can import |
| D5 | The bowls: tracking number `CT123456789PT`, **Sent** | It moves to *Sent 1*, with the number as a link |
| D6 | The customer's window from C8, reload | **Sent on …**, *Follow parcel CT123456789PT* |
| D7 | **Orders** → this order | Status **Shipped**, the tracking number, and a panel *Delivery* with the same buttons |
| D8 | In the panel, correct the number, **Save the number** | The customer sees the new one |
| D9 | **Shipments**: the vase, **Collected** | *Collected 1*; the order is *Shipped* |
| D10 | Cancel the third order (**Orders** → status *Cancelled*) | It leaves *To send* and is under *Cancelled* |
| D11 | Under *Sent*: **Undo** | It is back under *To send* (the order's status stays: that is yours to change) |

## E. Offers, and who sees what

| # | Do | You should see |
|---|---|---|
| E1 | **Discounts** → **Costs** | *Delivery* with *Standard*, *Express* and *Pick up*: from your prices page |
| E2 | **+ New offer**: only *Standard*, **Free**, from €75, label `Free delivery from €75`, **Create offer**. 2 × *Stoneware Bowl* to the checkout | Standard ~~€4.90~~ Free, Express €9.90 |
| E3 | Backoffice in a private window as `pat@maison-dune.test` / `dune-staff-2026` (packs orders) | **Shipments**, but not *Delivery prices* |
| E4 | **Delivery prices**: remove *Express*, **Save**. A checkout where express was chosen | *Something changed. Please check this again*: nobody orders something you don't offer |

## F. Turning it off

| # | Do | You should see |
|---|---|---|
| F1 | **Addons** → *Delivery* → **Turn off** | No delivery step, no box on product pages. Orders keep how they were sent |
| F2 | **Turn on** | Everything is back, prices too |

**Known limits**

- It works with your own price lists. Live prices and labels *from a carrier* need an addon for that carrier: *Acme Parcel*
  (`examples/addons/acme.parcel`) shows all of it with the pretend carrier. Use one of the two: each adds a step *Delivery*.
- Labels are made by OpenShop. A carrier with contract labels needs its own (that is what the CSV is for).
- One order is one shipment. Partial deliveries aren't possible yet.
- Nobody is told by email: OpenShop has no mail server. Customers see it on their order's page.
