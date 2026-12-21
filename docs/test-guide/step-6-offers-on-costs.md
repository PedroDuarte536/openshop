# Step 6: offers on delivery and other costs

What is new: offers can make delivery (or anything else an addon charges for) free or cheaper, and you decide which offers
go together. About 25 minutes. Every row was done in a real browser before you got this; the numbers are what you should see.

**Windows**

| Window | Address | Sign in |
|---|---|---|
| Backoffice | http://localhost:4200 | `owner@demo.test` / `demo-owner-2026` |
| Shop | http://localhost:3000 | nothing |
| Pretend carrier | http://localhost:4010 | nothing |

**Start fresh.** The numbers below need a fresh demo shop. In a terminal: `~/.cache/openshop-demo/run.sh reset` (about a
minute), then reload the windows. Use a private window for the shop, so that no old cart is in the way.

## A. Something that charges for delivery

| # | Do | You should see |
|---|---|---|
| A1 | Backoffice → **Addons** → click *Drop an addon zip here* and choose `docs/test-guide/addons/1-acme.parcel-1.0.0.zip` → tick every risk → **Install** | The addon's page, **Needs settings** |
| A2 | **API key**: `acme-demo-key`. **Sender's email**: `shop@example.com`. **Save settings** | The pill changes to **On** |
| A3 | **Discounts** → **Costs** (at the top right) | *Delivery* (`delivery`) with *Standard* and *Express* under it, added by Acme Parcel. Nobody filled this in |

## B. Free standard delivery from €50, express stays paid

| # | Do | You should see |
|---|---|---|
| B1 | On **Costs**: **+ New offer** | *Delivery and other costs* is chosen, *Delivery* is ticked, the discount is **Free** |
| B2 | Under 4, untick **Delivery**, tick **Standard** | |
| B3 | Name `Free delivery from 50`, label `Free standard delivery from €50`, **Minimum order value** `50`. **Create offer** | The preview at the right: *Delivery, standard* ~~€4.90~~ **Free**. Then the offer's page, **Running** |
| B4 | Shop: search *Stoneware Bowl* (€38), add it to the cart, **View cart** | Under the items: *Add €12.00 more for: Free standard delivery from €50* |
| B5 | **Checkout**. Name, email, then an address in Portugal (`Rua das Flores 12`, `1200-192`, `Lisbon`) | Step *Delivery*: Standard €4.90, Express €10.40. The summary repeats what is missing |
| B6 | **Change your cart…**, quantity **2**, **Checkout** | Standard: ~~€4.90~~ **Free**. Express: €10.40 |
| B7 | Standard, **Continue** | Summary: *Delivery, standard* ~~€4.90~~ Free, with the name of the offer. **Place order for €76.00** |
| B8 | Place it | The order's page shows the same |
| B9 | Backoffice → **Orders** → the order number | *Delivery, standard* with *Free standard delivery from €50: −€4.90*, total €76.00 |
| B10 | **Insights**, table *Delivery and other charges* | Delivery: paid €0.00, **taken off by offers €4.90**. The revenue above is €76.00 higher, without delivery |
| B11 | **Discounts** → **Costs** | The offer next to *Standard*; *1 order, offers took off €4.90* |

**Edge: the minimum looks at products after their own offers.**

| # | Do | You should see |
|---|---|---|
| B12 | Shop, empty cart: 2 × *Speckle Mug* (€22, in the winter sale) and 1 × *Dipping Bowl* (€14) | Products €58.00, winter sale −€8.80, total €49.20. *Add €0.80 more for: Free standard delivery from €50*, although the listed prices add up to €58 |

## C. A code for free delivery, on top of a sale

| # | Do | You should see |
|---|---|---|
| C1 | **Discounts** → **+ New offer** → **Voucher**. Under 4: **Delivery and other costs** | *Delivery* ticked, **Free** chosen |
| C2 | Under 8, look at *Can be on the same order as* | All four ticked: free delivery goes with everything by default |
| C3 | Name `FREESHIP`, label `Free delivery`, **Create offer**. Below: *Add a code* `FREESHIP`, **Add** | The code is in the list |
| C4 | Shop, empty cart: 1 × *Linen Mug* (€24, in the sale: €19.20). In the cart, code `freeship`, **Apply** | *Code FREESHIP is for delivery. You'll see it in the checkout.* |
| C5 | **Checkout** to the step *Delivery* | Standard **and** Express: crossed out, Free. Choose Express, **Continue**: **Place order for €19.20** |
| C6 | Empty the cart. 1 × *Ramen Bowl* (€42). Codes `FREESHIP` and `WELCOME10` | Both stay in the cart. *Welcome 10% off: −€4.20*, total €37.80 |
| C7 | **Checkout** (an email you haven't used yet), Standard | Free delivery **and** 10% off: €37.80 |
| C8 | Back in the cart, also apply `MARTA10` | *Choose how to save*: Marta's picks or Welcome 10%. Two codes for products don't add up; the code for delivery is in both |

## D. Only one of these

| # | Do | You should see |
|---|---|---|
| D1 | **Discounts** → **Groups** → **+ New group**. Name `Sale or free delivery`, tick *Winter sale – mugs* and *Free delivery from 50*, **Create group** | The group with both |
| D2 | Shop, a new private window: 4 × *Linen Mug* (€96, in the sale €76.80), **Checkout**, address as before, Standard | In the summary, *Choose how to save*: **Winter sale: total €81.70, best price**, and *Free standard delivery from €50: total €96.00* |
| D3 | Choose the second | Delivery Free, **Place order for €96.00**. Choose the first again: €81.70 |
| D4 | Backoffice → **Discounts** → **Simulator**. *Linen Mug*, quantity 4. **+ Add a cost**: *Delivery, standard*, `4.90`. **Simulate** | Total €81.70, both combinations to choose from. Under *Every offer*: *Free delivery from 50* doesn't go with the offers used, because of *only one of “Sale or free delivery”* |
| D5 | **Discounts** → **Groups** → **Delete**, click again | The shop (reload the checkout): both offers, **€76.80** |
| D6 | Open *Free delivery from 50*, under 8 untick **Offers on products**, **Save changes**, reload the checkout | The same choice as in D2: one switch on one side is enough |
| D7 | Tick it again, **Save changes** | €76.80 |

## E. Not for everyone, and when the addon goes

| # | Do | You should see |
|---|---|---|
| E1 | *Free delivery from 50* → under 3, **Except members of a profile** → tick *Trade buyers* → **Save changes** | |
| E2 | Shop, a new private window: **Account**, sign in as `jonas.weber@example.com` / `dune-demo-2026`. 3 × *Stoneware Bowl*, **Checkout** to *Delivery* | Trade prices (€79.80), and Standard costs €4.90. Signed out, the same cart has it free |
| E3 | Backoffice → **Addons** → *Acme Parcel*, at the bottom | *These offers are on costs that only Acme Parcel adds*: FREESHIP and *Free delivery from 50*, with a button to pause them. Don't |
| E4 | **Remove**, click again | |
| E5 | **Discounts** | Both offers: **Resting**, nothing adds delivery now. The filter *Resting* shows just these |
| E6 | Shop, any cart: apply `FREESHIP` | *Code FREESHIP is for delivery, and there is none on this order.* The checkout has no step *Delivery* |
| E7 | **Costs** | *Delivery* is still there: *Nothing now (last: Acme Parcel)* |
| E8 | **Addons** → install `13-openshop.delivery-1.1.0.zip` (another addon, which also calls it `delivery`). Menu → **Delivery prices** → *Express delivery there* `9.90` → **Fill in** → **Save** | *Saved. The checkout uses it now.* |
| E9 | **Discounts** | Both offers **Running** again. Nothing was made twice, and every code customers have works |

**Edge: two addons that call the same thing differently.**

| # | Do | You should see |
|---|---|---|
| E10 | Install `7-acme.gift-1.0.0.zip`. **Costs** | *Gift wrapping* (`wrapping`) as well, and a column *Counts as* that can be changed |
| E11 | *Gift wrapping* counts as: **Delivery** | The offer `FREESHIP` is for wrapping too now (a cart with it, wrapping chosen: free). In real life this is for `shipping` and `delivery` |
| E12 | Back to **Itself** | |

## What to look at with your own eyes

- Are the words in the cart clear to someone who never saw this? *Add €12.00 more for: …*, *Choose how to save*.
- Section 8 of an offer: is *Can be on the same order as* the question you would ask?

**Not part of this step:** offers for a cost that depend on *which* products are in the cart ("free delivery when you buy a
vase") don't exist. Say if you need them.
