# Addons

Addons change or extend the shop: **themes** (how it looks), **databases** (where it keeps everything) and **extensions**
(everything else, such as delivery). How it came to be, and what was left out: `docs/addons-plan.md`.

## The package

A folder (or a zip of it) with an `openshop.addon.json`. `official/openshop.delivery` is OpenShop's own addon for delivery:
it uses most of what is described here. `official/openshop.sqlite`, `.postgres` and `.mongo` are the databases. In `examples/addons`:

| | |
|---|---|
| `acme.nord` | A theme: layout, product, category and message pages, styles, settings, a block |
| `acme.extras` | Blocks in Svelte, plain JavaScript and Astro, places where they appear by themselves, and answers for visitors' browsers |
| `acme.parcel` | A complete one: delivery in the checkout, shipments, settings, screens. It talks to the pretend carrier in `examples/demo-carrier` |
| `acme.gift` | A checkout step with a Svelte component of its own |
| `acme.pickup` | A step that takes the place of the delivery address |
| `acme.troublemaker` | Tries what must not work |

| Field | | |
|---|---|---|
| `manifestVersion` | required | `1` |
| `id` | required | `vendor.name`, lower-case letters and digits. Permanent: the folder and (later) the addon's data are named after it. |
| `type` | required | `extension`, `theme` or `database` |
| `name`, `version`, `developer.name` | required | `version` is semantic (`1.2.0`) |
| `openshop` | required | The **addon API** versions it works with, e.g. `^0.2.4`. The addon API has its own number (now `0.2.4`, `ADDON_API_VERSION`), so OpenShop releases don't break addons. |
| `main` | extensions, databases | The `.js`/`.mjs` module that will run on the server |
| `theme` | themes | What it draws: see Themes |
| `settings` | optional | A JSON Schema file for the settings the owner fills in: see Settings |
| `events` | optional | What it wants to hear about: see Events |
| `storage` | optional | Its own tables, and its values on orders, products and customers: see Data |
| `backoffice` | optional | Its screens, panels and cards, and what it adds to lists: see In the backoffice |
| `checkout` | optional | Its steps and charges in the checkout: see Checkout |
| `storefront` | optional | Its blocks in the shop: see Blocks |
| `capabilities` | optional | What it needs beyond its own files: see below |
| `description`, `homepage`, `license`, `developer.url`, `developer.email` | optional | |

Unknown fields are refused, so a typo can't silently change what an addon asks for. For completion in your editor, point
`$schema` at `packages/addons/openshop.addon.schema.json`.

**Capabilities.** ⚠ = could do harm: the owner must accept it.

| Group | Values |
|---|---|
| `network` | Host names: `api.acme.dev`, `*.acme.dev`, `host:8443`; ⚠ `*` (any host); ⚠ addresses inside your own network |
| `data` | `products.read`, `carts.read`; ⚠ `products.write`, `orders.read`, `orders.write`, `customers.read`, `customers.write` |
| `checkout` | `steps`, `charges`; ⚠ `replaceSteps` |
| `storefront` | ⚠ `blocks` (its own parts in the shop and in the checkout: code in customers' browsers), `actions` (answers visitors' browsers) |
| `backoffice` | `screens` (pages of its own, isolated), `lists` (columns, filters and buttons in the lists of orders, products and customers) |
| `secrets` | ⚠ `read`: sees the keys typed into its settings instead of only using them |

An addon that asks for something it didn't declare gets an error (`code: "forbidden"`). A theme has no code on the server, so it
can only ask for `storefront: ["blocks"]`. Its risk (code in customers' browsers, on every page) always has to be accepted. A
database asks for nothing: it runs inside OpenShop and has everything, and that is the risk to accept.

**Dependencies.** Don't put `node_modules` in the zip. Add `package.json` and `package-lock.json`; OpenShop downloads
exactly the locked versions when the addon is installed. Development dependencies and install scripts are left out, so
packages that compile something while installing don't work. Only packages from an npm registry are allowed (no git,
files or links).

## The code

`main` exports one object. Every function gets `ctx` first, and may be async. All hooks are optional.

```js
export default {
  async onInstall(ctx, { keptData }) {},   // first installation; keptData: data from an earlier one is still there
  async onUpgrade(ctx, { from }) {},       // another version takes over (from may be newer); fix old data here
  async onEnable(ctx) {},                  // turned on and its settings are complete
  async onDisable(ctx) {},
  async onConfigure(ctx, { settings, changedSecrets }) {},  // before new settings are saved; ctx already uses them
  async onUninstall(ctx, { eraseData }) {},
  events: { "order.placed": async (ctx, event) => {} },
  actions: { listShipments: async (ctx, input, caller) => {} },   // for its pages in the backoffice
  async checkout(ctx, checkout) { return { steps: {}, charges: [] }; },   // its steps and charges in the checkout
  async chargeOptions(ctx) { return { delivery: [{ id: "express", title: "Express" }] }; },   // what its charges can be
  shopActions: { estimate: async (ctx, input, visitor) => {} },    // for its blocks in the shop
};
```

- **Throwing** an `Error` stops what is going on, and the owner sees its message ("Acme Parcel says: …"): an installation
  or upgrade is undone, settings aren't saved, turning on leaves the addon off. Turning off and removing always happen.
- **Hooks can run again** (a server may stop half-way), so they have to be safe to repeat.
- If `onUpgrade` fails, the old version goes on with its files and settings. What it had already changed in the addon's own
  data stays changed.
- `console.log` and `ctx.log.info/warn/error` go to the Log on the addon's page (the last 500 lines).
- Work has to finish before the function does: `await` everything. There is no work in the background; use `time.hourly`.

| `ctx` | |
|---|---|
| `ctx.settings.get()` | What the owner chose, with the defaults for the rest. Never secrets. |
| `ctx.fetch(url, { method, headers, body, basicAuth, timeoutMs })` | A request to a declared host; returns `ok`, `status`, `headers`, `json()`, `text()`, `bytes()`. https only (http inside your own network), no redirects, 15 s (at most 30), 5 MB. |
| `{{secret:apiKey}}` | In an address, a header, a body or `basicAuth`: OpenShop puts the secret in. The addon doesn't see it. |
| `ctx.secrets.read("apiKey")` | The secret itself, for services that need signed requests. Needs ⚠ `secrets: ["read"]`. |
| `ctx.data.collection("shipments")` | `insert get find count update updateWhere delete deleteWhere` on its own table |
| `ctx.data.batch([…])` | Several changes, all or none: `insert`, `update`, `updateWhere`, `delete` on its tables and `setFields` on records |
| `ctx.fields.get/set/find("order", …)` | Its own values on orders, products and customers |
| `ctx.checkout.changed()` | Say this when what your steps cost or offer changed for another reason than your settings (a page of yours saved new prices, for example): answers from before are forgotten, and `chargeOptions` is asked again |
| `ctx.orders.get/find/setStatus`, `ctx.products.get/find/update`, `ctx.customers.get/find/update` | The shop's records, each with its capability. Changes follow the shop's rules and are in the history as "Addon acme.parcel". |

Filters are like `{ status: "paid", total: { $gte: 50 } }` with `$eq $ne $gt $gte $lt $lte $in`; options are `{ sort: { createdAt: -1 }, limit, skip }`.
Errors have a `code`: `forbidden`, `invalid`, `duplicate`, `no_match`, `missing_secret`, `network`, `timeout`, `too_big`.

## Settings

An object schema whose properties OpenShop can draw as a form. Anything else is refused when the addon is installed.

| Schema | Form |
|---|---|
| `string` (with `format: "email"`, `"uri"` or `"textarea"`; `minLength`, `maxLength`) | Text |
| `string` with `writeOnly: true` | A secret: stored encrypted, never shown again |
| `string` with `enum` (and `enumNames` for the labels) | A choice |
| `number`, `integer` (`minimum`, `maximum`), `boolean` | Number, switch |
| `array` of `string` with `enum` | Several choices |
| `array` of `object` with simple properties (`minItems`, `maxItems`) | A table |

`oneOf: [{ "const": "a", "title": "A", "description": "…" }]` instead of `enum` gives each choice a text of its own.
`title`, `description`, `default` and `required` work as usual. An addon whose required settings are missing waits
("Needs settings"); its events wait with it. It starts by itself as soon as nothing is in the way. When the addon refuses settings because its service can't be reached, the
owner can choose **Save anyway**.

## Events

| Event | `event.data` |
|---|---|
| `order.placed` | `orderId` |
| `order.status_changed` | `orderId`, `from`, `to` |
| `product.changed` | `productIds` (up to 200): created, edited, hidden, deleted, restored. Not stock sold by orders. |
| `customer.created` | `customerId` |
| `time.hourly`, `time.daily` | `slot`: the hour (UTC), or the day in the shop's time zone. Also once soon after the addon is turned on. |

- An event is stored together with its order, so none gets lost, and handed over until the handler succeeds: after 10 s,
  30 s, 2 min, 10 min, 1 h, 3 h and 8 h. Then it is marked as failed and waits for **Try again now** (30 days).
- It can arrive **more than once** and not always in order. `event.id` stays the same: use it to recognise repeats.
- An addon isn't told about its own changes. While it is turned off, nothing is recorded for it. While it waits for
  settings, crashed or has edited files, events wait.

## Data

```json
"storage": {
  "collections": { "shipments": { "indexes": [{ "fields": ["orderId"], "unique": true }, { "fields": ["state", "at"] }] } },
  "fields": { "order": { "shipmentId": { "type": "string", "title": "Shipment", "index": true } } }
}
```

- **Collections** are tables of the addon's own. Declare an index for everything you look up or sort by; `unique` allows a
  value once (documents without it don't count). Documents have at most 256 KB.
- **Fields** are values on the shop's records. Staff see an order's on the Orders page. They are written like settings.
- Mark a field on products as `"editable": true` and everyone who may edit products can fill it in, in the product editor
  and in product files: a column `addon:acme.parcel.weight` in spreadsheets. The JSON backup has every value, editable or
  not, and brings them back if the addon is installed. The addon hears of changes as `product.changed`.
- No addon can see another addon's data. On an upgrade, `onUpgrade` runs before new indexes are made, so it can fix old
  data first; if the data still breaks a `unique` rule, the upgrade is undone.
- Removing an addon keeps its data and settings, unless the owner erases them (also possible later, on the Addons screen).
  Its secrets are always deleted.

## In the backoffice

```json
"capabilities": { "backoffice": ["screens"] },
"backoffice": {
  "folder": "ui",
  "screens": [{ "id": "shipments", "title": "Shipments", "file": "ui/shipments.html", "permission": "orders.view", "actions": ["listShipments"] }],
  "panels": [{ "id": "delivery", "title": "Delivery", "on": "order", "file": "ui/delivery.html", "permission": "orders.fulfil", "actions": ["createShipment"] }]
}
```

- A **screen** gets an entry in the menu. A **panel** appears on the page of every `order`, `product` or `customer`. A **card**
  (`cards`, written like screens) is on the start page, which is in the menu of everyone who has a card there.
- `permission` is one of the staff permissions (`orders.fulfil`…) or `owner`. Without it, screens and cards are for the owner,
  and panels for everyone who sees the record. Pages disappear while the addon is off.
- Pages are ordinary HTML, CSS and JavaScript, written with whatever you like (build it first). Only files in `folder` can
  be loaded, and nothing from other sites.

```html
<link rel="stylesheet" href="/api/addon-ui/sdk.css"><script src="/api/addon-ui/sdk.js"></script>
<script>
  const { record, selection, view, user } = await openshop.ready; // record: { type: "order", id } on a panel
  const rows = await openshop.call("listShipments", { state });   // actions.listShipments(ctx, input, caller)
</script>
```

| | |
|---|---|
| `openshop.call(action, input)` | Runs one of the actions the manifest lists for this page, in the addon's own code on the server. An error there is an error here. `caller` has `name`, `owner`, `view` and `record`. 30 s, 5 MB. |
| `openshop.openRecord("order", id)` | Goes to an order, a product or a customer |
| `openshop.openScreen("shipments")` | Goes to one of the addon's own screens |
| `openshop.openLink("https://…")` | Offers a link to another site: the person sees where it leads and decides |
| `openshop.changed()` | Something about the record changed: its page loads it again |
| `window.print()` | Prints the page of the addon, nothing around it: labels and lists (see `official/openshop.delivery/ui/paper.js`) |

A page can't call the shop's API, not even the person's own orders: it asks its addon's code, which has what the owner
accepted. `sdk.css` gives it the look of the backoffice; leave it out to bring your own.

**In OpenShop's own lists.** OpenShop draws these from what the manifest says; no code of the addon runs in the backoffice.

```json
"capabilities": { "backoffice": ["screens", "lists"] },
"storage": { "fields": { "order": { "shipment": { "type": "string", "title": "Delivery", "oneOf": [{ "const": "open", "title": "To send" }, { "const": "sent", "title": "Sent" }] } } } },
"backoffice": {
  "lists": { "order": { "columns": ["shipment"], "filters": ["shipment"] } },
  "buttons": [
    { "id": "send", "title": "Mark as sent", "on": "order", "action": "sendOrders", "permission": "orders.fulfil" },
    { "id": "print", "title": "Print labels", "on": "order", "opens": "shipments", "permission": "orders.fulfil" }
  ]
}
```

- `lists`: columns and filters for `order`, `product` and `customer`, from the values the addon keeps on them (`storage.fields`), so
  keep these up to date. Filters are for choices and yes/no. After an upgrade, fill them in with `onUpgrade`.
- `buttons` appear when someone selects records in the list, and on the page of an order or a customer. `action` gets
  `{ ids }` (at most 200) and may return a short text, which is shown. `opens` is one of the addon's screens; it finds
  `selection: { type: "order", ids }` in `openshop.ready`. A button can have both.
- `permission` works as for panels. A button that opens a screen is only there for those who may open that.
- The owner can turn off each column, filter, button, panel and card on the addon's page.

## Checkout

```json
"capabilities": { "data": ["carts.read"], "checkout": ["steps", "charges"] },
"checkout": {
  "steps": [{ "id": "delivery", "title": "Delivery", "after": "address" }],
  "charges": [{ "kind": "delivery", "title": "Delivery", "options": [{ "id": "standard", "title": "Standard" }, { "id": "express", "title": "Express" }] }]
}
```

The code has **one function for all of it**. It is told the checkout as it is now, and answers with what its steps ask and
what they cost. It is asked again after every answer and every change of the cart, so it doesn't have to remember anything.

```js
async checkout(ctx, { delivery, items, values }) {
  if (!delivery) return { steps: { delivery: { text: "Prices depend on where it goes." } } };
  const cents = values.delivery?.service === "express" ? 990 : 490;
  return {
    steps: { delivery: { form: { required: ["service"], properties: { service: { type: "string", title: "Service",
      oneOf: [{ const: "standard", title: "Standard", description: "2 to 4 days", cents: 490, charge: "delivery.standard" }, { const: "express", title: "Express", cents: 990, charge: "delivery.express" }] } } } } },
    charges: values.delivery ? [{ kind: "delivery", option: values.delivery.service, label: "Delivery", cents }] : [],
  };
}
```

| It is told | Needs | |
|---|---|---|
| `values` | | What was answered in its own steps, by step id |
| `currency`, `signedIn`, `placing` | | `placing`: the order is being placed right now |
| `items` | `carts.read` | Each with `productId`, `sku`, `name`, `qty`, `unitCents`, `totalCents`, `values` (its own values on the product, such as a weight) and `components` of bundles |
| `subtotalCents`, `discountCents`, `productsCents` | `carts.read` | `productsCents`: after offers |
| `delivery` | `carts.read` | `country`, `postcode`, `city`; `null` until the address is there. With `customers.read`: the whole address |
| `contact` | ⚠ `customers.read` | `name`, `email`, `phone` |

| It answers, for each step | |
|---|---|
| nothing, or `skip: true` | The step isn't shown |
| `form` | What to ask, written like settings (without secrets and tables). `cents` on a choice is shown next to it; with `charge` (its tag), also what is left of it with the shop's offers |
| `text` | Shown above the form; without a form, the step is only information |
| `error` | Why it isn't possible ("We don't deliver there"). The order can't be placed |
| `data` | Anything, for its own component |
| `provides` | For a step that `replaces` one of ours: what that step would have asked. `address`: `line1`, `line2`, `postcode`, `city`, `country`. `contact`: `name`, `email`, `phone` |

- **Charges** have a `kind` from the manifest, a `label` and whole `cents` (0 is shown as "Free"). The kind says what it is
  for, whichever addon it comes from: use `delivery`, `payment` or `wrapping` if one fits. Reports show them apart from
  products.
- **Offers on charges** are the shop's: you always say the full price. The owner makes offers for a tag, `delivery` (all of it)
  or `delivery.express` (one option), and they outlive your addon: without anything of that kind they rest. Name options
  in the manifest when they are always the same, or with `chargeOptions` when they come from your settings, so that offers
  can be made before the first order. What an offer took off is on `order.charges[].discounts`.
- **Nobody pays an amount they haven't seen.** When the order is placed, everything is asked again. If it costs something
  else than shown, the shopper sees the new total first.
- An answer to an earlier form that no longer fits (express isn't possible in this country) is asked again.
- **Where a step comes:** `after` is `start`, `contact`, `address` (the default), another step of yours, or a step of
  another addon (`acme.parcel:delivery`). If that one isn't there, it comes last.
- **When it doesn't answer** (10 seconds, a crash, a mistake in the answer): what it said about exactly the same checkout in the last
  10 minutes still counts. Otherwise the owner's choice does (Settings → Checkout): nobody can order, or orders are taken
  without it and marked. If your *service* is down, answer anyway, with a price the owner chose for that.
- On the order: `order.charges`, `order.answers` (only your own) and `order.delivery`.

**A component of its own.** `"component": "shop/Delivery.svelte"` shows the step your way. It needs ⚠ `storefront: ["blocks"]`.

| It gets | |
|---|---|
| `step` | `title`, `text`, `fields`, `values`, `error`, `data` |
| `submit(values)` | Sends the answers. They are checked against `form`, if there is one: always give one unless the answer is too free for it |
| `busy`, `issues` | While they are checked, and `[{ field, message }]` if something is wrong |
| `checkout`, `money(cents)` | The whole checkout as the page has it; an amount in the shop's currency |

- It is compiled into the shop's pages when the addon is turned on. If that fails, the shop stays as it was, and the owner
  sees your file and line on the Pages screen. If it can't be shown, the form is.
- It can use its own folder and the packages of the addon, nothing else of the server. It can only send requests to the
  shop (`connect-src 'self'`), and can't use `innerHTML`-like functions (Trusted Types).
- `step.fields[].options[].nowCents` is what is left of a price with the shop's offers. Show it if you show prices yourself.

**Orders from other systems** go through the same steps in one request: `POST /api/shop/orders` with `items`, `customer`,
`delivery` and `answers: { "acme.parcel:delivery": { "service": "express" } }`. What is missing comes back as `409
checkout_incomplete`, with the steps and their fields. Steps that require nothing can be left out.

## Blocks

A block is something of yours in the shop. The owner puts it on pages with the page builder, and you can have it appear by
itself in certain places (slots), where the owner can turn it off.

```json
"capabilities": { "storefront": ["blocks", "actions"] },
"storefront": {
  "blocks": [{ "id": "countdown", "title": "Countdown", "component": "shop/Countdown.svelte",
               "settings": { "required": ["hour"], "properties": { "hour": { "type": "integer", "title": "Until (hour)", "default": 16 } } } }],
  "slots": [{ "slot": "cart.summary", "block": "countdown", "settings": { "hour": 16 } }],
  "actions": ["estimate"]
}
```

| `component` | Good for | How |
|---|---|---|
| `.svelte` | Anything interactive | Drawn in advance with the page, then comes to life in the browser when someone gets near it. Pages are finished files, so what depends on *now* or on the visitor belongs in an `$effect`. If it can't be drawn in advance, the browser draws it |
| `.js` | Small things, or code you have already | Exports a function that gets an empty element and the same object. It may return a function that cleans up. No `innerHTML` |
| `.astro` | Texts, pictures, tables | Finished HTML. Nothing runs in the browser |

- Each gets `settings` (what the owner typed for this place, or the slot's), `page` (`kind`; on product pages `product` with
  `id`, `name` and `price`; on order pages `orderId`) and, except for Astro, `shop`: `money(cents)` and `call(action, input)`.
- **`shop.call("estimate", input)`** runs `shopActions.estimate(ctx, input, visitor)` on the server, if the manifest names it.
  Every visitor's browser can send anything there: check it. An `Error` you throw is what the visitor reads. `visitor` has
  `key` (the same for one visitor for a day, says nothing about them), `signedIn`, and with ⚠ `customers.read` `customer`.
  10 seconds, 200 KB, and each visitor has a budget of requests.
- The look is yours, with the shop's variables: `--primary --accent --text --bg --surface --muted --line --radius --font-head
  --font-body`.

| Slot | Where | |
|---|---|---|
| `page.top`, `page.bottom` | Every page | |
| `product.after-buy`, `product.bottom` | Product pages, under "Add to cart" and at the end | |
| `category.top`, `category.bottom` | Category pages and the whole shop | |
| `cart.items`, `cart.summary`, `checkout.summary`, `order.details` | Under the products, under the totals, on the page of an order | Not for `.astro` |

## Themes

```json
"type": "theme",
"settings": "settings.schema.json",
"theme": {
  "layout": "Layout.astro",
  "styles": ["styles/nord.css"],
  "pages": { "product": "pages/Product.astro" },
  "look": { "primary": "#1F4D3A", "font": "editorial", "radius": 2 }
}
```

Everything is optional: a theme can be only a stylesheet. What it doesn't draw looks as it does without it.

- **`layout`** is what is around every page; the page comes in its `<slot />`. Pages the owner made "without header and
  footer" don't use it.
- **`pages`**: `home`, `page` (pages from the page builder), `product`, `category`, `search`, `cart`, `checkout`, `order`, `account`,
  `setPassword`, `message` (not found and the like). Each gets **OpenShop's version in its `<slot />`**: leave it out to draw the
  page yourself, or put something around it. The cart, the checkout and the account are interactive: put something around
  them, and give them your look with CSS.
- **`look`** are colours, a font and corners that go with it. The owner decides whether to use them, and can change them.
- Components get `page`, `shop` (name, currency, categories) and `settings`. What is in them: `apps/storefront/src/lib/data.ts`.

```astro
---
import { Designed, Slot, Widget, price } from "openshop:shop";
const { page, shop, settings } = Astro.props;
---
<h1>{page.product.name}</h1> {price(page.product.price, shop)}
<Widget type="productPrice" /> <Widget type="addToCart" label="Buy" />
```

| From `openshop:shop` | |
|---|---|
| `<Widget type="…" />` | A widget of the page builder with this page's data: `productPrice` (with the visitor's offers), `productOffers`, `productVariants`, `addToCart` (and the slot after it), `productGallery`, `searchFilters`, `resultsBar`, `productGrid` (`source="results"`, or your own `products`), `searchBox`, `cartLink`, `categoryNav`… Prices, forms and the cart work by themselves. Its attributes are what the builder's panel for it has |
| `<Designed part="header" />`, `"footer"` | What the owner made in the page builder |
| `<Slot name="product.bottom" />` | A place for addons' blocks. Pages you draw yourself should have theirs |
| `price(amount, shop)` | An amount in the shop's currency |

In a `<script>` or a Svelte component, `openshop:browser` has `api(method, url, body)`, `money(cents)` and `showCount(n)`.

**From installing to visitors.** Installing changes nothing. *Look at it* compiles the shop with the theme and opens it for one
person. *Use it* compiles it too, and if that fails, nothing is changed. A new version of the theme in use is tried before it
is installed. A mistake that only shows on some pages (a product without photos, say) makes those look as they do without
the theme, and the owner sees which and why on the Pages screen. *Go back* brings back the theme and the colours from before.

| API | Needs `pages.manage` |
|---|---|
| `GET /api/themes` | What is installed, which is in use, what was before |
| `POST /api/themes/preview` | `{ id, look }` → a link that shows the shop with it for two hours. `id: null`: without a theme |
| `PUT /api/themes/current` | `{ id, look }`, or `{ back: true }` |

## Databases

An addon of type `database` keeps everything the shop knows. One is in use at a time; the owner moves the shop from one to
another under Addons → Database, which copies everything and compares it (`docs/backoffice-hosting.md`).

```json
{ "manifestVersion": 1, "id": "acme.store", "type": "database", "name": "Acme Store", "version": "1.0.0", "developer": { "name": "Acme" }, "openshop": "^0.2.4", "main": "index.js", "settings": "settings.schema.json" }
```
```js
export default {
  // settings: what the owner filled in, secrets included. dir: this server's folder for databases that are files.
  async open({ settings, dir, DuplicateKeyError, BatchError }) {
    const store = new AcmeStore(settings.url, { DuplicateKeyError, BatchError });
    return { store, about: `Acme 3.1 at ${store.host}` };   // a few words for people, never the password
  },
};
```

- `store` has the methods of `DataStore` in `packages/db/src/types.ts`: collections of JSON documents with find, count and atomic changes;
  `batch` (all or nothing), `setIndexes`, and `collections`, `scan` and `load` for moving. `official/openshop.postgres` is a complete one in about 270 lines.
- `insert`, `batch` and `setIndexes` have to throw exactly the errors they are given, so that the shop can tell "exists already" from "is broken".
- The checks in `packages/db/src/check.ts` decide. Run them while you write it (`checkStore(store)`); the shop runs them again before it
  moves to your database.
- `open` must fail when the database can't be used, within 20 seconds. Messages may be shown to the owner (secrets in them are blanked out).
- It runs **inside OpenShop**, not in a process of its own: everything else needs it. Its files are checked before each start; if they
  aren't what was installed, the shop doesn't start.
- The one in use can't be removed. A new version of it is tried on the shop's database before it is installed, and used from the next start on.

| API | Only the owner |
|---|---|
| `GET /api/database` | Which is in use, which there are, and how far a move is |
| `POST /api/database/check` | `{driver, values, secrets}` → whether it works, and what is in it. Changes nothing |
| `POST /api/database/move` | The same, and `replace: true` if there is a shop in it that may be deleted. Goes on in the background |
| `POST /api/database/cancel` | Stops a move, until its last part |

## How it is kept apart

Each extension is a process of its own (databases aren't: see above), started when it is needed and stopped after 5 quiet minutes. Node's permission
model lets it read its own folder and nothing else: no other files, network, programs, threads or native code. It starts
without the server's environment. What that leaves open is closed too: `node:sqlite` (it opens files outside the
permission model) is switched off, and signals to other processes are blocked. Everything else goes through OpenShop,
which checks each request.

- Too much memory (128 MB of objects, 384 MB in all), a crash or a handler that never ends affects only the addon. After 5
  crashes in 10 minutes it stays off until the owner presses **Start again**.
- Requests only go to declared hosts, and never to the server's own network unless that was declared and accepted.
- What it draws in the shop is compiled by a process that can only read the addon's folder and packages, and drawn by one
  that can only read the compiled pages: no other files, no network, no environment. So neither a component nor a theme can
  carry the server's keys or database into the shop's pages. Tested with 19 ways to try.
- Secrets are encrypted with AES-256-GCM. The key is in `SECRETS_KEY` or a file outside the database.
- Its backoffice pages run in a frame without an origin (`sandbox`). They can't read the backoffice, its session or cookies,
  send requests, load anything from elsewhere, open windows or leave. Tested in Chromium against images, requests,
  beacons, styles, fonts, prefetching, forms, WebSockets, frames, workers and navigation. (It can show messages and print.) **One way out stays open:**
  WebRTC, which browsers don't let a page forbid yet (the rule for it is sent all the same). Through it, an addon's page
  could pass on what the addon's own code gave it, not more.
- **What this doesn't do:** an addon with `orders.read` and a host of its own can send your orders there. That is what the
  risks are for. The separation also relies on Node: for a stricter one, run OpenShop in a container. If the server itself
  is killed while an addon is stuck in a loop, that addon's process stays behind and has to be ended by hand.

## Installing

Always the same steps: check the package → show what it can do → accept the risks → download dependencies → put it in
place → record it. Only the record makes an addon exist. Only the owner can do this.

1. **Backoffice:** Addons → drop the zip.
2. **API**, with the zip as base64 (`$TOKEN` from `POST /api/auth/login`):

       base64 -w0 acme.parcel.zip | jq -R '{zip: .}' \
         | curl -s $SHOP/api/addons/review -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' -d @-
       base64 -w0 acme.parcel.zip | jq -R '{zip: ., accept: ["data:orders.read"]}' \
         | curl -s $SHOP/api/addons -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' -d @-

   `accept` names each risk. Without it the answer is `409 risks_not_accepted` with the list. Send the review's
   `fingerprint` too to install exactly what you reviewed.
3. **Folder:** put it in the addons folder, named after the addon's id, then `POST /api/addons` with
   `{"folder": "acme.parcel"}`, or press Review on the Addons screen. Until then it does nothing.

| Also | |
|---|---|
| `GET /api/addons`, `GET /api/addons/:id` | What is installed, its status, and folders that aren't |
| `DELETE /api/addons/:id` | Removes it. Files from a zip are deleted; a folder someone put there stays. Its data stays unless `?eraseData=true`; `DELETE /api/addons/:id/data` erases what an earlier removal kept. |
| `POST /api/addons/:id/enable`, `/disable` | Turns it on (also after crashes) and off |
| `PUT /api/addons/:id/slots` | `{off: ["product.after-buy/stars", "column/order/shipment"]}`: places in the shop and in the backoffice where nothing of it appears. `places` of `GET /api/addons/:id` names those in the backoffice |
| `GET`, `PUT /api/addons/:id/settings` | `{values, secrets, version}`; `secrets` holds only the ones to change (`null` removes one); `skipCheck: true` saves without asking the addon |
| `GET /api/addon-views`, `POST /api/addon-views/:addon/:view/call` | For any staff member: the pages they may open, the buttons, columns and filters they have, and `{action, input, recordId}` for one of the pages |
| `POST /api/addon-buttons/:addon/:button` | `{ids}`: presses one of the buttons. `{message}`: what the addon says |
| `GET /api/products?addon.acme.parcel.size=large` | Products with this value of an addon (`yes`, `no`; `-` for none) |
| `GET /api/addons/:id/log`, `/events`; `POST …/events/retry` | What it says and does; try failed events again |

An upgrade asks only for risks that are new. Going back to an older version is a risk of its own. If anything fails, the
installed version stays as it was. Installations, upgrades and removals are in the Activity log, with the risks accepted.

**Status.** `on`; `off`; `waiting` (required settings are missing); `halted` (kept crashing); `changed` (files, or its
dependencies', aren't the ones installed: it won't run until someone reviews and accepts them); `missing`;
`incompatible` (made for another addon API); `installed` (a theme or database that isn't in use).

## Settings for whoever runs the server

| Variable | Default | |
|---|---|---|
| `ADDONS_DIR` | `addons` | Where addons live, and which database is in use (`.database`). Keep it on a disk that survives updates, and back it up. Several API processes must share it. |
| `ADDON_MAX_MB` | 20 | Largest zip. A reverse proxy must allow a third more (base64), and 5 minutes for slow downloads. |
| `SECRETS_KEY` | none | Opens the addons' encrypted keys: a long random text (16 characters or more), the same on every server. |
| `SECRETS_KEY_FILE` | `secrets.key` | Used without `SECRETS_KEY`: created the first time a secret is saved. Back it up apart from the database. Without it the owner has to type every key again. |
| `ADDON_MEMORY_MB` | 128 | Memory for each addon's objects |
| `ADDON_DEVELOPER_MODE` | `false` | For writing addons: edited files take effect at once and don't stop an addon; its folder may be a link or a git checkout and keeps its own `node_modules`. Not for real shops. |
| `ADDON_NPM_REGISTRY` | npm's | Download dependencies only from here (a private registry or mirror), whatever the lockfile says |
| `ADDON_NPM_CONFIG` | none | An `.npmrc` with that registry's credentials |
| `ADDON_NPM_BLOCK` | none | Packages no addon may use: `event-stream, axios@<1.8.0` |
| `ADDON_NPM_AUDIT` | `warn` | Known security problems in dependencies: `warn` (the owner must accept them), `block` (high and critical ones can't be installed, nor anything that can't be checked) or `off` |

npm must be installed on the server. It runs without the server's environment, so it never sees `AUTH_SECRET` or the
database address. Identical dependency files of different addons are stored once (hard links in `ADDONS_DIR/.store`).
