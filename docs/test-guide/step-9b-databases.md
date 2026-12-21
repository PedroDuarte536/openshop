# Step 9b: another database for your shop

SQLite, PostgreSQL and MongoDB are addons now, all three included. **One is always in use, and only one.** Your shop can move
from one to another while it is open: everything is copied, compared, and then the shop switches over. About 25 minutes.
Every row was done in a real browser before you got this.

**Windows:** backoffice http://localhost:4200 (`owner@demo.test` / `demo-owner-2026`), shop http://localhost:3000.
**Start fresh:** in a terminal, `~/.cache/openshop-demo/run.sh reset`, then reload the windows and sign in.

The demo has two databases waiting on this computer:

| | Connection string |
|---|---|
| A real PostgreSQL 16 | `postgres://shop:demo@localhost:5433/shop` |
| A **stand-in** for MongoDB, which I wrote: it speaks MongoDB's language, but it isn't MongoDB | `mongodb://localhost:27117/` |

## A. What is in use

| # | Do | You should see |
|---|---|---|
| A1 | **Addons** → **Database** (top right) | *SQLite, In use, the file …/db.sqlite. Chosen by whoever started this server.* Below, three databases to move to |

## B. To PostgreSQL

| # | Do | You should see |
|---|---|---|
| B1 | *PostgreSQL* → **Use this…** → **Try it out** with nothing filled in | *is required* at the connection string |
| B2 | `postgres://shop:wrong@localhost:5433/shop` → **Try it out** | *It can't be opened: password authentication failed for user "shop"* |
| B3 | `postgres://shop:demo@localhost:5433/shop` → **Try it out** | After a second or two: *It works: PostgreSQL 16… It is empty, ready for your shop.* Nothing is changed yet |
| B4 | Change the schema to `maison` | The result is gone: what you changed has to be tried out again. Do that |
| B5 | **Move my shop to it** | It is done in a few seconds: *Your shop moved from SQLite to PostgreSQL…*, and *PostgreSQL, In use* |
| B6 | **Products**, **Orders**, **Discounts**, **Pages** | Everything is there, and you are still signed in |
| B7 | Shop: order a *Linen Mug*. Backoffice: change the price of the *Bud Vase* | Both work. They are in PostgreSQL only |
| B8 | In a terminal: `~/.cache/openshop-demo/run.sh` (restarts everything). Reload | Still PostgreSQL, although the server is started with the SQLite file: what you choose here counts |

## C. While customers order

| # | Do | You should see |
|---|---|---|
| C1 | In a terminal: `~/.cache/openshop-demo/run.sh fill` | 100,000 made-up log entries, so that a move takes a while |
| C2 | Have the shop open with something in the cart, at the last step of the checkout | |
| C3 | **Database** → *MongoDB* → `mongodb://localhost:27117/` → **Try it out** → **Move my shop to it** | Three steps and a bar. *Your shop goes on as usual* |
| C4 | At once: place the order, then look at products | The shop is as fast as ever |
| C5 | When step 3, *Switch over*, begins: put something in a cart | It waits until the move is over (about ten seconds here), then it is in the cart |
| C6 | **Orders** after the move | The order from C4 is there: it was copied too |

## D. Stopping, and things that go wrong

| # | Do | You should see |
|---|---|---|
| D1 | *PostgreSQL* → the same connection string, schema `maison` → **Try it out** | *There is a shop in it: Maison Dune, with 25 products… Your shop left it on …* and a box to tick. Without it, you can't go on |
| D2 | Tick it, **Move my shop to it**, then at once **Stop the move** | *The move to PostgreSQL was stopped. Your shop is still on MongoDB, and nothing is lost.* |
| D3 | Again **Use this…**, schema `maison` → **Try it out** | *It has a copy in it that was never finished, which will be replaced* |
| D4 | **Move my shop to it**, and at once in a terminal: `~/.cache/openshop-demo/run.sh postgres-off` | *The move to PostgreSQL failed: …* Your shop is still on MongoDB. Then `~/.cache/openshop-demo/run.sh postgres-on` |
| D5 | Start the move again, and at once: `~/.cache/openshop-demo/run.sh crash` (like a power cut). Then `~/.cache/openshop-demo/run.sh`, reload | Your shop is still on MongoDB. After half a minute at most: *failed: The server that was moving the shop stopped* |
| D6 | *MongoDB* → **Use another one…** → the connection string you are on → **Try it out** | *This is the database the shop is using now.* |

## E. Back to a file

| # | Do | You should see |
|---|---|---|
| E1 | *SQLite* → **Use this…**, file `second.db` → **Try it out** → **Move my shop to it** | On SQLite again, in the new file |
| E2 | *SQLite* → **Use another one…**, file `db.sqlite` → **Try it out** | *There is a shop in it… Your shop left it on …*: the first database is as it was when the shop left it |
| E3 | **Activity** | Every move: who, from where, to where, and those that failed |
| E4 | Private window as `dana@maison-dune.test` / `dune-staff-2026`, address http://localhost:4200/database | *You don't have access to Addons*: only the owner |

**Good to know**

- The old database stays as it was. Nothing deletes it; that is up to you.
- A server that is started with a database the shop has left refuses, and says where the shop is now: nobody sells from an old copy by accident.
- Which database is in use is written in the addons folder (`.database/current.json`), because it can't be in the database itself. Back that folder up.
- Several servers of one shop move together. One that can't reach the new database stops the move before it begins.
- Other databases can be added as addons of type `database` (see *docs/addons.md*). They run inside OpenShop itself, so installing one asks you to accept that risk.

**Not checked:** a real MongoDB. There is none here, and I can't download one. The addon was tested with MongoDB's own driver
against the stand-in above and another one (`mongo-java-server`). Before a real shop uses it, run
`MONGO_URL=mongodb://… npm test -w packages/db` against yours.
