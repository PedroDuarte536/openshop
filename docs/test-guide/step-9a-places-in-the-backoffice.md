# Step 9a: addons in your lists and on the start page

An addon can now add to screens that are OpenShop's own: **columns** and **filters** in the lists of orders, products and
customers, **buttons** for what you select there, and **cards** on a start page. OpenShop draws all of it from what the addon
declares; the addon's code never runs inside the backoffice. The delivery addon (1.1.0) uses every one of them. About 15
minutes. Every row was done in a real browser before you got this.

**Windows:** backoffice http://localhost:4200 (`owner@demo.test` / `demo-owner-2026`), shop http://localhost:3000.
**Start fresh:** in a terminal, `~/.cache/openshop-demo/run.sh reset`, then reload the windows and sign in.

## A. Install, and three orders

| # | Do | You should see |
|---|---|---|
| A1 | **Addons** → choose `docs/test-guide/addons/13-openshop.delivery-1.1.0.zip` | Under *What it can do*, among the rest: *Add columns, filters and buttons to your lists of orders, products and customers* |
| A2 | Tick the three risks, **Install** | The menu has **Start** at the top, and *Shipments* and *Delivery prices* below |
| A3 | **Start** | A card *To send*: *Nothing to send. Well done!* |
| A4 | **Delivery prices** → *Start with the usual*: Portugal, `4.90`, `9.90`, `14.90`, **Fill in**. **+ Add a place**: `Studio`, `Rua das Flores 12, Lisbon`. **Save** | *Saved. The checkout uses it now.* |
| A5 | Shop, in three private windows (or one after the other): *Stoneware Bowl* with **Standard**, *Linen Mug* with **Standard**, *Linen Mug* with **Pick up: Studio** | Three orders |

## B. The list of orders

| # | Do | You should see |
|---|---|---|
| B1 | **Orders** | Two new columns: *Delivery* (*To send*, *To send*, *To pick up*; *—* for orders from before the addon) and *Tracking number*. A box to tick in front of every order |
| B2 | Above the list: **Delivery: To send** | Only the two |
| B3 | Tick the box in the table's head | A dark bar: *2 selected*, **Print labels**, **Mark as sent** |
| B4 | **Print labels** | *Shipments* with *The 2 orders you selected*, both ticked. Its **Print labels** opens the print window (cancel it) |
| B5 | Reload the page | Still the two. **Show all shipments**: the usual screen |
| B6 | **Orders** → **Delivery: To send** → tick both → **Mark as sent** | *2 orders are marked as sent.* The list is empty now (*No orders match*) |
| B7 | **Show all orders** | Both are *Sent*, and their status is *Shipped* |
| B8 | Tick one that was sent and the one to pick up → **Mark as sent** | *Nothing was changed. 1 is picked up by the customer. 1 was sent, collected or cancelled already.* |
| B9 | **Delivery: not set** | Orders from before the addon. Tick one that is *Paid*, **Mark as sent**: *1 order is marked as sent.* (If none is paid, set one to *Paid* first) |
| B10 | Open the order to pick up | The same two buttons, next to its status |

**Edge: filter after selecting.** Tick everything, then choose a filter: the bar counts only what you still see, and a button
only does something to those.

## C. Products

| # | Do | You should see |
|---|---|---|
| C1 | **Products** → *Stoneware Bowl* → **Edit** → *Delivery*: weight `900`, **Save**. *Moon Vase*: *Can't be sent, only picked up* **Yes**, **Save** | A column *Weight (g)*: `900`, and *—* where it is missing |
| C2 | On the left, *From addons*: **Can't be sent, only picked up: Yes** | Only *Moon Vase*. The address of the page has the filter in it: a reload keeps it |

## D. The start page

| # | Do | You should see |
|---|---|---|
| D1 | **Start** | *1 to pick up*, with order and name |
| D2 | Click the order's number; go back; **All shipments** | The order; the screen *Shipments* |
| D3 | Sign out and in again | You begin on **Start** |

## E. Who sees what

| # | Do | You should see |
|---|---|---|
| E1 | In a private window: `pat@maison-dune.test` / `dune-staff-2026` (packs orders) | Begins on **Start**. In *Orders*: columns, filter and both buttons |
| E2 | `vera@maison-dune.test` (may look at everything, change nothing) | Columns and filter, but nothing to tick, and no *Start* |

## F. Only what you want

| # | Do | You should see |
|---|---|---|
| F1 | **Addons** → *Delivery* → **In the backoffice** | Everything it adds, each with a switch |
| F2 | Turn off *Tracking number*, *Mark as sent* and *To send*. Then **Orders** | No such column, only **Print labels**, and no *Start* in the menu |
| F3 | Turn them on again | Everything is back |
| F4 | **Turn off** the addon | The lists are as before, and its values are back under *Items*. Turn it on again |

**For developers:** `backoffice.lists`, `buttons` and `cards` in the manifest, see *docs/addons.md*. The delivery addon is the
example: `official/openshop.delivery/openshop.addon.json`.

**Known limits**

- Filters are for choices and yes/no, not for text or numbers.
- A button works for up to 200 selected records.
- `backoffice: ["scripts"]` (an addon's own code inside the backoffice) is gone. It never worked, and nothing needs it now.
