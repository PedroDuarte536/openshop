# Step 7: themes, and addons' blocks on pages

What is new: a theme can change how the whole shop looks, you can look at it before visitors do, and go back with one
click. Addons can bring blocks: for the page builder, and for places where they appear by themselves. About 25 minutes.
Every row was done in a real browser before you got this.

**Windows:** backoffice http://localhost:4200 (`owner@demo.test` / `demo-owner-2026`), shop http://localhost:3000.
**Start fresh:** in a terminal, `~/.cache/openshop-demo/run.sh reset`, then reload the windows.

## A. Install a theme

| # | Do | You should see |
|---|---|---|
| A1 | **Addons** → click *Drop an addon zip here* and choose `docs/test-guide/addons/10-acme.nord-1.0.0.zip` | Type *theme*, and what it may do: *Decide how every page of your shop looks*, with a warning that its code runs in your customers' browsers |
| A2 | Tick the risks, **Install** | Its page: **Installed**, *Not in use* |
| A3 | Reload the shop | Nothing changed |

## B. Look at it first

| # | Do | You should see |
|---|---|---|
| B1 | **Pages** → **Themes** | *OpenShop's own look* (in use) and *Nord*, with its colours and what it draws |
| B2 | *Nord* → **Look at it** | The button says *Preparing…* for about ten seconds. Then a new tab: your shop with the menu at the side, in green, and at the bottom *Preview of Nord. Only you see it like this* |
| B3 | In that tab: a category, a product, **Put it in the cart**, the cart, and an address that doesn't exist (http://localhost:3000/nope) | All in the new look. Prices, offers, filters and the cart work |
| B4 | Open http://localhost:3000 in a **private window** | The old look: visitors notice nothing |
| B5 | In the preview tab: **End the preview** | The old look in this tab too |

## C. Use it, and go back

| # | Do | You should see |
|---|---|---|
| C1 | **Themes** → *Nord* → **Use it** | *Your shop uses Nord now.* In the private window (reload): the new look, with its colours |
| C2 | **Pages** | Header, footer, product and category pages: *Drawn by Nord. Your design is kept*. *Search results* isn't: the theme leaves that to you |
| C3 | Open **Product page** in the builder | A note that visitors don't see this design now |
| C4 | Search in the shop | Your design of the search page, inside the theme's frame |
| C5 | **Themes** → *Nord* → **Settings**: *Where the menu is* **At the top**, another line under the name, **Save settings** | After a few seconds (reload) the menu is at the top |
| C6 | **Themes** → **Go back to it** (the yellow bar) | Your old shop: header, product page **and the colours** from before |
| C7 | *Nord*: untick *With its colours, font and corners*, **Use it** | Nord's layout in your own colours |

## D. Themes with mistakes

| # | Do | You should see |
|---|---|---|
| D1 | *Nord* is in use. **Addons** → install `11-acme.nord-1.1.0-broken.zip` | Refused: *The shop's pages can't be made with Nord. Nothing was changed.*, with the file and line. The shop is as it was, version 1.0.0 |
| D2 | **Themes** → *OpenShop's own look* → **Use it**. Install the same zip again | Now it can be installed (it isn't in use) |
| D3 | **Look at it**, and **Use it** | Both say what is wrong and where. The shop stays as it is |
| D4 | Install `10-acme.nord-1.0.0.zip` again (tick *Go back from version 1.1.0 to 1.0.0*), **Use it** | Works again |

## E. Blocks of an addon

| # | Do | You should see |
|---|---|---|
| E1 | **Addons** → install `12-acme.extras-1.0.0.zip` | On its page, *In the shop*: two things that appear by themselves, each with a switch |
| E2 | After *Publishing* is done (**Pages** says so): any product page in the shop | Under the button: five stars, *Be the first to rate it*. Click the fourth: *4 of 5 from 1 visitor, 4 from you*. Reload: still there |
| E3 | The cart, with something in it | Under the total: *Order within … and it leaves today* (after 16:00: tomorrow) |
| E4 | **Pages** → **+ New page** → *Blank*, title `Opening`, address `opening`, **Create and open builder**. On the left, *From addons*: click **Notice** | A box on the page: *Notice: see it in the shop*. On the right: its settings |
| E5 | **Publish** without typing anything | Refused: *Notice: Text is required.* |
| E6 | Type `Closed on Monday`, tone **Warm**, **Publish**, **View live page** | The notice, in the shop |
| E7 | **Addons** → *Acme Extras* → turn off *Star rating* | After publishing: no stars on product pages. The cart still has the countdown |
| E8 | **Turn off** the addon, look at `/s/opening` | The page without the notice, no error. In the builder: *The addon this came from is off or was removed* |
| E9 | **Turn on**, look again | The notice is back, with its text |
| E10 | The theme brings one too: in the builder, *Large quote* (only while *Nord* is installed and in use) | Type a sentence, publish, look |

## F. Removing a theme that is in use

| # | Do | You should see |
|---|---|---|
| F1 | **Addons** → *Nord* → **Remove**, click again | The shop goes back to your own design, still in Nord's colours |
| F2 | **Themes** → **Go back to it** | The colours from before Nord |

**With staff accounts:** `dana@maison-dune.test` / `dune-staff-2026` designs pages: she can look at and use themes that are
installed, but can't install one (no *Install*, and no menu *Addons*).

**Known limits**

- Blocks of addons can't be seen inside the page builder, only in the shop (a preview there would need to compile the page).
- With a CDN in front of the shop, open the preview at the server's own address: a CDN doesn't know about previews.
- A mistake that only shows on one product makes that one page fall back to your own design. **Pages** lists it.
