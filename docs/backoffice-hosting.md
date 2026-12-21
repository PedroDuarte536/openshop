# Deployment notes: backoffice hosting, reverse proxy, database

The backoffice is a static Angular app (`cd apps/backoffice && npx ng build` → `dist/backoffice/browser`). Serve it
from its own address (e.g. `https://admin.your.shop`, and set `BACKOFFICE_URL` on the API so invitation links are
absolute). Send every backoffice response with these headers:

```
Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' https: data: blob:; connect-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'
X-Frame-Options: DENY
Referrer-Policy: no-referrer
X-Content-Type-Options: nosniff
```

Why (plan S9): the session token is kept in `localStorage`. `script-src 'self'` means no injected inline script or event
handler can run: not in the backoffice, and not in the page-builder canvas either, because the canvas is an `srcdoc`
iframe and inherits the policy. That is what keeps a staff member who may only design pages from running script as
the owner. `frame-ancestors 'none'` / `X-Frame-Options` stop clickjacking, and `no-referrer` keeps URLs out of other
sites' logs. The production build has no inline scripts: critical-CSS inlining is off in `angular.json` because its
loader is an inline script.

The dev server (`ng serve`) sends the same CSP (see `angular.json` → `serve.options.headers`). It leaves out
`X-Frame-Options` there, because it would also be added to the proxied shop pages that the Pages screen previews in
iframes.

`/api`, `/shop`, `/s/`, `/uploads`, `/assets` and `/search` go to the API (same address through a reverse proxy, as in
`proxy.conf.json`, or a separate address). The API sends its own headers for the shop; don't add the backoffice headers
to those responses.

Example (nginx):

```nginx
server {
  server_name admin.your.shop;
  root /srv/openshop/backoffice/browser;
  location ~ ^/(api|shop|s|uploads|assets|search)(/|$) { proxy_pass http://127.0.0.1:3000; proxy_set_header X-Forwarded-For $remote_addr; }
  location / {
    try_files $uri /index.html;
    add_header Content-Security-Policy "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' https: data: blob:; connect-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'" always;
    add_header X-Frame-Options DENY always;
    add_header Referrer-Policy no-referrer always;
    add_header X-Content-Type-Options nosniff always;
  }
}
```

## The shop's pages: `SITE_DIR`, CDN

The shop is finished files in `SITE_DIR` (default `site`). Everything in it can be made again: don't back it up.

| | |
|---|---|
| First start | The pages are compiled (3 to 20 seconds, about 400 MB of memory for that moment) and drawn. Until then visitors see "The shop is being prepared" (503) |
| After an update of OpenShop | The same, next to the current pages. Visitors keep those until the new ones are ready |
| After a change of content | Only pages that look different are replaced: under a second for one product, about 12 seconds when all 5,000 change |
| Disk | About 10 KB per page. The version before is kept |

- **CDN:** pages say `public, max-age=0, s-maxage=60`, so a CDN may keep them for a minute and browsers ask whether they are
  still the same. `/assets/shop/…` never changes under the same name and can be kept for a year. Never keep `/api/…`,
  `/shop/order/…` and `/shop/account/…` (they say so themselves). Addresses with `?…` on `/shop`, `/shop/category/…` and
  `/search` have to reach the server with their parameters.
- **Several API processes** can share one `SITE_DIR` (one writes at a time) or have one each. Either way a change made
  through another process is noticed within 5 seconds.
- **Problems** are on the Pages screen of the backoffice, with the compiler's words.
- `SHOP_URL` is the shop's address: the backoffice uses it for "View your shop" and for account links.

## Reverse proxy: `TRUST_PROXY`

The sign-in limits (per address, per address + account) and the IP shown in the Activity log use the client's
address. Behind a reverse proxy or load balancer, the API only sees the proxy's address, so **every visitor would
share one address**: one person's failed sign-ins would slow everyone, and the log would show only the proxy.

Tell the API which proxy may report the real client address (in `X-Forwarded-For`):

    TRUST_PROXY=10.0.0.5                 # the proxy's address
    TRUST_PROXY=10.0.0.5,10.1.0.0/16     # several proxies or a range (CIDR)

- Use the proxy's address or range. `TRUST_PROXY=true` trusts any sender, so a client could put any address in the header and get around the sign-in limits. Don't use it on a server reachable without the proxy.
- Without `TRUST_PROXY` the header is ignored (safe, but behind a proxy everyone shares one address).
- Hop counts (e.g. `1`) are not supported by the server framework's current version; use addresses.
- Make sure the proxy *replaces* or *appends to* `X-Forwarded-For` (nginx: `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`).

Checked by `apps/api/test/security.test.ts` ("client addresses…").

**Several API processes:** the sign-in limits and the link-guessing limits are kept in memory, per process. With N
processes behind a load balancer, an attacker gets up to N times the attempts. Keep a single API process, or accept
this until shared limits exist (future work FW6 in `docs/iam-plan-v2.md`). Sessions, permissions and the activity log
are in the database and work across processes.

## Database

Three databases come with OpenShop, each as an addon of type `database` in `official/`. A shop uses one of them.

| | For | Needs | Good to know |
|---|---|---|---|
| **SQLite** (default) | One server | A disk | One file. Several processes on the *same* computer can share it |
| **PostgreSQL** (tested with 16) | Several servers; a provider that looks after the database | A database with `ENCODING 'UTF8'`, and a user that may create a schema in it (or owns one) | Everything is in one schema (`openshop`), one table per collection, as JSON. Nothing else in the database is touched |
| **MongoDB** | Several servers | A database of its own, on a **replica set** (one member is enough: `mongod --replSet rs0`, then `rs.initiate()`) | On a single server without one there are no transactions: OpenShop undoes a failed change step by step, but a crash at that very moment can leave it half done |

**The first time**, the environment says which one: `DB_PATH=/srv/openshop/openshop.db`, or `POSTGRES_URL=postgres://…`, or
`MONGO_URL=mongodb://…` (one of the last two, not both). **Later**, the owner can move the shop to another one in the backoffice: Addons →
Database. From then on that choice counts, and the variables are only used if it is gone.

**A move**, step by step: the new database is opened and tried out (the same 19 checks as the tests of `packages/db`) → everything is copied
while the shop is open → what has changed since is copied, again and again, until little is left → on every server, changes wait (reading
goes on) → the last differences are copied, and every document is compared → all servers switch. Until that last moment the shop is
on the old database, so whatever fails leaves it there. The old database isn't changed, apart from a note that the shop has left it.

| | |
|---|---|
| How long | About 100,000 records in 10 seconds for each pass. Changes wait for the length of one pass at the end, at most two minutes; after that whoever makes one is asked to try again |
| Several servers | They must share `ADDONS_DIR` and the key for secrets. One that can't open the new database stops the move before it begins. One that was frozen or cut off in the meantime finds out before it changes anything |
| Where the choice is kept | `ADDONS_DIR/.database/current.json`, with the connection string encrypted. **Back up `ADDONS_DIR` and the secrets key together with the database.** |
| Going back | Move again. A database that has a shop in it is only overwritten when the owner ticks that |
| If `current.json` is lost | A server that would then start with a database the shop has left refuses, and says where the shop went. `DATABASE_USE_ANYWAY=true` goes on with the old one all the same, once |
| Uploads, finished pages, addons' files | Aren't in the database, and stay where they are |
| Other programs that write to the database | Stop them during a move. The comparison at the end notices them, and the move fails |

**Backups.** SQLite: `sqlite3 openshop.db ".backup copy.db"` (also while the shop runs). PostgreSQL: `pg_dump -n openshop`. MongoDB: `mongodump`.

**Indexes** are made by the server when it starts (`apps/api/src/database/indexes.ts`), and by addons for their own data. With 60,000
orders, a customer's orders take 0.6 ms on SQLite and 5 ms on PostgreSQL instead of 120 ms. The first start of this version with a big
database takes longer, once. Indexes made by hand with the SQL that used to be on this page aren't needed any more.

**What was tested.** `scripts/stress-database-move.py` moves a shop with two servers from database to database while customers' changes come
in through both and one of the servers is killed or frozen at a random moment: in 37 moves, none of about 40,000 changes that had been answered was
lost. All API tests pass on SQLite and on a real PostgreSQL 16 (`TEST_DB=postgres POSTGRES_URL=… npm test -w apps/api`), and on
a stand-in for MongoDB that speaks its protocol (`packages/db/test/pretend-mongo.ts`), through MongoDB's own driver. **No real MongoDB has been used
yet** (future work FW17): run `MONGO_URL=… npm test -w packages/db` against yours before a real shop depends on it.

Still open (future work): isolating the builder canvas in a sandboxed iframe that talks to the backoffice only through
`postMessage`, and moving the session to an HttpOnly cookie (D4).
