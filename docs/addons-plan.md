# Addons: the steps, and why in this order

| | Step | Needs | State |
|---|---|---|---|
| 1 | **Foundation:** manifest, installing, risks, dependencies | | done |
| 2 | **Runtime:** isolated processes, hooks, events, secrets, own data, settings forms | 1 | done |
| 3 | **Backoffice:** addon screens and panels, order page, values on products | 2 | done |
| 4 | **Storefront base** (Astro): publishing, shared header, footer and look, home, category, product, search and builder pages | | done |
| 5 | **Checkout:** steps, charges and recalculation on the server; cart, checkout, confirmation and account pages in Astro and Svelte. Addons add and replace steps and add charges. The old shop pages are gone | 2, 4 | done |
| 6 | **Offers on costs:** free or cheaper delivery in the discounts engine, and which offers go together | 5 | done |
| 7 | **Themes as addons:** page mapping, preview, going back, a second theme. Blocks of addons: on pages and in their own places | 4, 5 | done |
| 8 | **Delivery addon**, end to end, with offers on delivery (`official/openshop.delivery`) | 3, 5, 6 | done |
| 9a | **Into OpenShop's own screens:** columns, filters and buttons in lists, cards on a start page | 3 | done |
| 9b | **Databases as addons:** SQLite, PostgreSQL, MongoDB; moving a shop from one to another | 2 | done |

**Not in this plan: paying** (decided: later, on its own). Orders are placed and "payment is arranged separately". A payment addon needs what step 5
built (a last step, and a charge of the kind `payment`) and one thing more: an order that waits for the bank's answer.

## What steps 4 and 5 built

- **The shop is files.** Every plain address is a finished page. After a change, all pages are worked out again and only
  those that look different are drawn and replaced, one by one. Addresses with filters, words or page numbers are drawn
  when someone asks, by the same compiled pages.
- **Three layers.** The server works out what a page shows (`apps/api/src/site/data.ts`). The compiled Astro pages draw it
  (`apps/storefront`), in a process that can't reach anything else. The browser asks the shop's API for what is personal or
  changes all the time: prices, stock, cart, checkout, account.
- **A failed build changes nothing.** The new version of the pages is made next to the current one.
- **One look, one header, one footer, one currency** for the shop. A page can have its own look, or no header and footer.
- **The checkout keeps no state of its own.** Cart and answers go in; steps, charges and total come out, each time. An
  addon is told the checkout as it is and answers with what its steps ask and cost.
- **Charges are apart from products** on orders, in totals and in reports. Each has a *kind*, such as `delivery`: that is
  the tag step 6 builds on.

Changed from the earlier plan, and why:

| Planned | Built | Why |
|---|---|---|
| Filters only work with JavaScript | They work without it, and can be indexed | The compiled pages can also draw on request (about 10 ms), so nothing had to be written twice |
| A map of which change affects which page | All pages are worked out again, compared by fingerprint, and only different ones drawn | With 5,000 products the comparison takes about 0.7 s. A map would have to know every relation (bundles, variants, "you may also like") and be wrong whenever a new one is added |
| Charges named `code` or by addon | Named by `kind` | So offers and reports don't depend on which addon adds them |

## What steps 6, 7 and 8 built

**Offers on costs.** An offer is for products *or* for costs by tag (`delivery`, `delivery.express`). Products are priced first, costs
after, with the same dates, codes, customers, limits and reports. Decided, and built that way:

| Decision | Chosen | Why |
|---|---|---|
| What happens to delivery offers when the addon goes | They stay and **rest**; the next addon with the same tag wakes them. The removal screen lists them | Changing carrier loses nothing, and customers' codes stay valid |
| How deep in the engine | Costs are a second kind of target | Product prices can't change by accident; "10% off everything including delivery" is two offers in a campaign |
| Which offers go together | A switch per kind on each offer (both sides have to allow it), and groups: "only one of these" | Said where the offer is made. Groups say the rest without editing every offer |
| When rules leave several possibilities | All are worked out, the best is preselected, the shopper sees the others with their totals, delivery included | Nobody ends up with a worse price because of the order of a list |
| How many codes | Up to five per cart. Two codes for *products* don't add up unless both offers allow it | A code for delivery and one for products belong together |

Changed while building, and why:

| Planned | Built | Why |
|---|---|---|
| Three switches (product offers, delivery offers, codes) | Four: products and costs, each with and without a code | With three, "FREESHIP goes with WELCOME10, but WELCOME10 not with another product code" can't be said |
| Addons name their options in the manifest | There, or with a function (`chargeOptions`) | In most delivery addons the owner makes them up |
| Warn when a new offer leads to too many combinations | The same, and the cart still gets a price: the 256 most promising are compared | Refusing to save would be worse than a price that is nearly always the best |

**Themes and blocks.** We own the addresses, the head of the page and every form; a theme has components for what is around
pages and for each kind of page, and gets our version of it to use or leave out. Changed: slots aren't files that a theme
may replace, but names (`product.after-buy`) that addons put blocks in and themes put on their pages. And blocks can ask their
addon's code something (`shopActions`), because without that a delivery estimate or a rating wasn't possible.

**The delivery addon** is the proof that the rest is enough: it uses only what every addon can use. Two things were missing and
are in the API now: `ctx.checkout.changed()` and printing from an addon's page.

## What step 9 built

**9a. Places we define, and nothing else** (decided: option A). The manifest says which values become columns and filters, which buttons there
are for selected records, and which cards are on the start page; OpenShop draws them. `backoffice: ["scripts"]`, an addon's
own code inside the backoffice, is gone from the manifest: it never did anything, and there was no case that needed it. The delivery
addon (1.1.0) uses every one of the new places.

**9b. Databases as addons** (decided: all three are addons, exactly one is in use, and a shop can change). Until now this page said that a
database *can't* be an addon "like the others". That is still true for how it runs, and not for how it is used:

| | Other addons | Databases |
|---|---|---|
| Where the code runs | In a process of its own | Inside OpenShop: everything needs it, many times per request. Installing one from someone else means accepting that |
| Where it is written that it is in use | In the database | In a file next to the addons, which all servers share |
| On and off | Each on its own | One is always in use. The shop *moves* to another |

**The interface had no way to move.** `DataStore` was there, with one set of checks for every database, but it could only look up
documents by a filter: it couldn't say which collections there are, read all of one, or write many at once. Added: `collections`,
`scan` and `load`. While PostgreSQL was built against the checks, they found out where SQLite and MongoDB had been answering differently
(`$ne` on a missing value, `limit: 0`, two indexes on the same fields); the checks say now what is right, and all three do it.

| Decision | Chosen | Why |
|---|---|---|
| When to copy | While the shop is open, then again what has changed; only the last pass makes changes wait | A shop with 200,000 records would be closed for a minute otherwise; like this, changes wait 10 to 20 seconds |
| How to be sure | Every document is compared at the end, on both sides, while nothing can change | Counting isn't proof |
| If something fails | Until the very last step the shop is on the old database. That step is writing one small file | There is no state in between |
| Several servers | They follow through files in the addons folder, each has to agree twice, and one that was away has to look before it changes anything | No extra service; the folder had to be shared already |
| The old database | Stays as it was, with a note that the shop has left it. A server that starts with it by mistake refuses | Two servers selling from two databases would be the worst outcome |
| JSON in PostgreSQL | `json`, not `jsonb`, and one function that makes any value comparable | The order of fields is kept, and one index serves text and numbers |
| Indexes | Made by the server now. They used to be SQL to run by hand | What was made by hand wouldn't have moved along |

## Left out, on purpose

| | Decided |
|---|---|
| Paying | Later, on its own. A payment addon needs a last step and a charge of the kind `payment` (both there), and an order that waits for the bank's answer (not there) |
| A starter kit for developers (`npm create openshop-addon`, types, trying a function without a shop) | Not now |
| A place to find addons, and "there is a new version" | Not now. Owners have a zip |
| An addon's own code inside the backoffice | No |

## What could come after

- **A real MongoDB.** Everything was tested through MongoDB's own driver, but against stand-ins.
- **Email.** Delivery, accounts and orders would all use it; addons can only send any through a service of their own today.
- **Addons that work with each other**, such as a carrier that plugs into the delivery addon instead of bringing its own step.
- **More places** in the backoffice, when an addon needs one: filters for text and numbers, cards for customers.
