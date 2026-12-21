#!/usr/bin/env python3
"""Browser test of the shop (its real pages, scripts and Content-Security-Policy), against a seeded demo shop.

    API=http://localhost:3100 python3 scripts/e2e-storefront.py

Needs Playwright for Python with Chromium. It PLACES ORDERS, so run it against a throw-away instance, not your demo.
Fails on any console error or CSP violation.
"""
import json, os, re, sys, urllib.request
from playwright.sync_api import sync_playwright, expect

BASE = os.environ.get("API", "http://localhost:3100")
SHOTS = os.environ.get("SHOTS", "/tmp/e2e-shots")
os.makedirs(SHOTS, exist_ok=True)

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ENV = dict(l.strip().split("=", 1) for l in open(os.path.join(ROOT, ".env.demo")) if "=" in l and not l.startswith("#"))
DEMO_PASSWORD = "dune-demo-2026"  # set for the demo accounts by seed-demo.py

def get(path):
    with urllib.request.urlopen(BASE + path) as r: return json.loads(r.read())

def admin(method, path, body=None):
    if not hasattr(admin, "token"):
        req = urllib.request.Request(BASE + "/api/auth/login", data=json.dumps({"email": ENV["ADMIN_EMAIL"], "password": ENV["ADMIN_PASSWORD"]}).encode(), headers={"content-type": "application/json"}, method="POST")
        admin.token = json.loads(urllib.request.urlopen(req).read())["token"]
    req = urllib.request.Request(BASE + path, data=json.dumps(body).encode() if body is not None else None, method=method, headers={"authorization": f"Bearer {admin.token}", **({"content-type": "application/json"} if body is not None else {})})
    try:
        with urllib.request.urlopen(req) as r: b = r.read(); return json.loads(b) if b else None
    except urllib.error.HTTPError as e: raise RuntimeError(f"{method} {path}: {e.code} {e.read().decode()[:300]}")

def sign_in(page, email, password=DEMO_PASSWORD):
    page.goto(f"{BASE}/shop/account")
    page.fill("input[name=email]", email)
    page.fill("input[name=password]", password)
    page.get_by_role("button", name="Sign in").click()
    expect(page.locator("h1")).to_contain_text("Hello")

def add(page, product):
    """Puts one of a product into the cart from its page, and opens the cart."""
    page.goto(f"{BASE}/shop/product/{product['id']}")
    page.get_by_role("button", name="Add to cart").click()
    page.get_by_role("link", name="View cart").click()
    expect(page.locator(f"[data-os-line='{product['id']}']")).to_be_visible()

def checkout(page, name=None, email=None, line1="1 Test Street"):
    """From the cart through the checkout's own steps. A signed-in customer's name is there already, the email isn't asked."""
    page.get_by_role("link", name="Checkout", exact=True).click()
    if name: page.get_by_label("Full name").fill(name)
    if email: page.get_by_label("Email").fill(email)
    page.get_by_role("button", name="Continue").click()
    page.get_by_label("Country").select_option("PT")
    page.get_by_label("Address", exact=True).fill(line1); page.get_by_label("Postcode").fill("1200-192"); page.get_by_label("Town or city").fill("Lisbon")
    page.get_by_role("button", name="Continue").click()
    expect(page.get_by_role("button", name="Place order for")).to_be_visible()

def main():
    products = {p["name"]: p for p in get("/api/shop/products")}
    problems = []
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        page = browser.new_page(viewport={"width": 1280, "height": 900})
        def on_console(m):
            if m.type not in ("error", "warning"): return
            url = (m.location or {}).get("url", "")
            # Expected: web fonts (this may run offline), and the answers to what this test does wrong on purpose: an invalid
            # code (400), nobody signed in (401), more than there are (409), a used link (410), an empty field (422).
            if "Failed to load resource" in m.text and (re.search(r"fonts\.(googleapis|gstatic)\.com", url) or re.search(r"status of (400|401|409|410|422)", m.text) and "/api/shop/" in (url or "/api/shop/")): return
            problems.append(f"console {m.type}: {m.text} ({url})")
        page.on("console", on_console)
        page.on("pageerror", lambda e: problems.append(f"page error: {e}"))

        # 1. Shop grid: the Winter sale (20% on mugs) shows as new price + struck-through original + badge.
        page.goto(f"{BASE}/shop")
        mug = page.locator(f'[data-os-price="{products["Linen Mug"]["id"]}"]')
        expect(mug.locator(".os-now")).to_have_text("€19.20")
        expect(mug.locator(".os-was")).to_contain_text("€24.00")
        expect(mug.locator(".os-badge")).to_have_text("−20%")
        expect(mug).to_have_attribute("title", "Winter sale (Category offer)")
        page.screenshot(path=f"{SHOTS}/1-shop.png", full_page=False)
        # Not discounted: untouched list price
        page.goto(f"{BASE}/search?q=stoneware+bowl")
        expect(page.locator(f'[data-os-price="{products["Stoneware Bowl"]["id"]}"]')).to_have_text("€38.00")
        print("ok  shop grid shows sale prices from the API")

        # 2. Product page: offers box with the applied offer and the alternative (transparency).
        page.goto(f'{BASE}/shop/product/{products["Bud Vase"]["id"]}')
        box = page.locator("[data-os-offers]")
        expect(box).to_be_visible()
        expect(box.locator(".os-offer--on b")).to_have_text("Clearance price")
        expect(box.locator(".os-offer--on span")).to_have_text("€19.00")
        expect(box.locator(".os-offer").nth(1)).to_contain_text("Vase lovers")
        expect(box.locator(".os-offer").nth(1)).to_contain_text("€24.65")
        expect(box.locator(".os-offer").nth(1)).to_contain_text("Also applies; your best price is used")
        expect(page.locator(".os-price .os-now")).to_have_text("€19.00")
        page.screenshot(path=f"{SHOTS}/2-product.png", full_page=False)
        print("ok  product page lists the applied offer and the alternative")

        page.goto(f'{BASE}/shop/product/{products["Linen Mug"]["id"]}')
        expect(page.locator("[data-os-offers] .os-offer--on small")).to_contain_text(re.compile(r"Until .* \(Lisbon time\)"))
        print("ok  end time shown in shop time (Lisbon)")

        # 3. Cart: line prices, savings, limited offer (save for later), code vs automatic choice.
        add(page, products["Linen Mug"])
        add(page, products["Moon Vase"])
        total, panel = page.locator("[data-os-total]"), page.locator(".os-savings")
        expect(page.locator("[data-os-cart-count]")).to_have_text("2")
        expect(panel.locator("legend").first).to_contain_text("Your savings")
        expect(page.locator(f"[data-os-line='{products['Linen Mug']['id']}'] .os-item-p .os-now")).to_have_text("€19.20")
        expect(page.locator(f"[data-os-line='{products['Moon Vase']['id']}']")).to_contain_text("Vase lovers")
        # Moon Vase 68 -> 15% = 10.20 (within the €20 budget); total = 19.20 + 57.80 = 77.00
        expect(total).to_have_text("€77.00")
        limited = panel.locator("label", has_text="Use Vase lovers on this order")
        expect(limited).to_contain_text("€87.20")
        page.screenshot(path=f"{SHOTS}/3-cart.png", full_page=True)
        print("ok  cart shows per-line sources, savings and the save-for-later option")

        # Unknown code: generic message
        panel.locator("input[name=code]").fill("NOPE-1234")
        panel.locator("form.os-codeform button").click()
        expect(panel.locator("[role=alert]")).to_have_text("This code isn't valid.")
        # WELCOME10 (10% on orders from €40, first order, not combinable): choose between options
        panel.locator("input[name=code]").fill("welcome10")
        panel.locator("form.os-codeform button").click()
        expect(panel).to_contain_text("Code WELCOME10 added.")
        choose = panel.locator("fieldset", has_text="Choose how to save")
        expect(choose).to_be_visible()
        expect(choose.locator("label").nth(0)).to_contain_text("Automatic offers: total €77.00")
        expect(choose.locator("label").nth(0)).to_contain_text("best price")
        expect(choose.locator("label").nth(1)).to_contain_text("Code WELCOME10: total €82.80")
        page.screenshot(path=f"{SHOTS}/4-choice.png", full_page=True)
        choose.locator("input[value=code]").check()
        expect(total).to_have_text("€82.80")
        print("ok  code vs automatic offers: both totals shown, shopper can switch")
        choose.locator("input[value=automatic]").check()
        expect(total).to_have_text("€77.00")

        # Save the limited offer for later
        panel.locator("label", has_text="Use Vase lovers on this order").locator("input").uncheck()
        expect(total).to_have_text("€87.20")
        panel.locator("label", has_text="Use Vase lovers on this order").locator("input").check()
        expect(total).to_have_text("€77.00")
        print("ok  save for later toggles the limited offer and the total")

        # Quantities: the total follows, and never more than there are.
        page.get_by_role("button", name="One more Linen Mug").click()
        expect(total).to_have_text("€96.20")
        box = page.get_by_label("Quantity of Linen Mug")
        box.fill("99"); box.press("Enter")
        expect(page.get_by_role("alert")).to_contain_text(re.compile(r"^Only \d+ left"))
        page.get_by_role("button", name="One less Linen Mug").click()
        expect(total).to_have_text("€77.00")
        print("ok  quantities change in the cart, up to what is in stock")

        # 4. Checkout: step by step; what the button says is what is charged.
        page.get_by_role("link", name="Checkout", exact=True).click()
        page.get_by_role("button", name="Continue").click()
        expect(page.get_by_text("Full name is required")).to_be_visible()
        page.goto(f"{BASE}/shop/cart")
        checkout(page, "E2E Shopper", "e2e.shopper@example.com")
        page.screenshot(path=f"{SHOTS}/5-checkout.png", full_page=True)
        page.reload()  # the answers are kept with the cart
        page.get_by_role("button", name="Place order for €77.00").click()
        expect(page.locator("h1")).to_contain_text("Thank you, E2E Shopper")
        expect(page.locator("#os-live")).to_contain_text("Winter sale: −€4.80")
        expect(page.locator("#os-live")).to_contain_text("Vase lovers: −€10.20")
        expect(page.locator("#os-live")).to_contain_text("1200-192 Lisbon")
        expect(page.locator("[data-os-total]")).to_have_text("€77.00")
        page.screenshot(path=f"{SHOTS}/5-confirmation.png", full_page=True)
        print("ok  checkout charges the displayed total and the confirmation shows the discounts")

        # 5. Returning guest: the €20 Vase lovers budget is partly used, which can only be known once the email is typed.
        add(page, products["Moon Vase"])
        expect(total).to_have_text("€57.80")
        expect(panel).to_contain_text("checked when you place your order")
        checkout(page, "E2E Shopper", "E2E.Shopper+again@example.com")
        expect(page.locator(".os-summary")).to_contain_text("−€9.80")
        page.screenshot(path=f"{SHOTS}/6-returning.png", full_page=True)
        page.get_by_role("button", name="Place order for €58.20").click()
        expect(page.locator("h1")).to_contain_text("Thank you, E2E Shopper")
        print("ok  returning guest: what is left of the limited offer is known as soon as the email is")

        # 6. Accounts: a new customer activates the one-time link the owner created, and lands in their account.
        ctx = browser.new_context(viewport={"width": 1280, "height": 900})
        acc = ctx.new_page()
        acc.on("console", on_console)
        cust = admin("POST", "/api/customers", {"email": "e2e.new@example.com", "name": "New Customer"})
        link = admin("POST", f"/api/customers/{cust['id']}/links", {"purpose": "activate"})
        acc.goto(BASE + link["path"])
        expect(acc.locator("h1")).to_have_text("Set your password")
        acc.fill("input[name=password]", "a long password")
        acc.fill("input[name=confirm]", "a long password")
        acc.locator("form button").click()
        expect(acc.locator("h1")).to_have_text("Hello, New Customer")
        acc.goto(BASE + link["path"])
        expect(acc.locator("h1")).to_have_text("This link is no longer valid")
        ctx.close()
        print("ok  one-time activation link: set password, signed in, link can't be reused")

        # 7. Trade profile member: profile prices everywhere, with the profile's label; "Your offers" lists them.
        ctx = browser.new_context(viewport={"width": 1280, "height": 900})
        tp = ctx.new_page()
        tp.on("console", on_console)
        sign_in(tp, "jonas.weber@example.com")
        offers = tp.locator("#os-live")
        expect(offers).to_contain_text("You are a member of: Trade price")
        expect(offers).to_contain_text("Trade discount")
        expect(offers).to_contain_text("Trade mug price")
        tp.screenshot(path=f"{SHOTS}/7-account.png", full_page=True)
        tp.goto(f"{BASE}/shop")
        expect(tp.locator(f'[data-os-price="{products["Linen Mug"]["id"]}"] .os-now')).to_have_text("€15.00")
        tp.goto(f"{BASE}/search?q=stoneware+bowl")
        expect(tp.locator(f'[data-os-price="{products["Stoneware Bowl"]["id"]}"] .os-now')).to_have_text("€26.60")
        tp.goto(f'{BASE}/shop/product/{products["Linen Mug"]["id"]}')
        box = tp.locator("[data-os-offers]")
        expect(box.locator(".os-offer--on")).to_contain_text("Trade mug price")
        expect(box.locator(".os-offer--on")).to_contain_text("Trade price")
        expect(box).to_contain_text("Winter sale")
        tp.screenshot(path=f"{SHOTS}/8-trade-product.png", full_page=False)
        add(tp, products["Linen Mug"])
        expect(tp.locator("p.os-msg").first).to_contain_text("Signed in as Jonas Weber")
        expect(tp.locator(f"[data-os-line='{products['Linen Mug']['id']}']")).to_contain_text("Trade mug price · Trade price")
        checkout(tp, line1="Kastanienallee 71")
        expect(tp.locator("[data-os-step=contact]")).to_contain_text("jonas.weber@example.com")
        tp.get_by_role("button", name="Place order for €15.00").click()
        expect(tp.locator("h1")).to_contain_text("Thank you")
        expect(tp.locator("#os-live")).to_contain_text("Trade mug price")
        tp.goto(f"{BASE}/shop/account")
        expect(tp.locator("#os-live")).to_contain_text("Received")
        ctx.close()
        print("ok  profile member: trade prices in grid, product page, cart and checkout; Your offers")

        # 8. Personal code: one click in the cart; nobody else can use it.
        sofia_code = next(c["code"] for c in admin("GET", "/api/customers/" + next(c["id"] for c in admin("GET", "/api/customers") if c["email"] == "sofia.rossi@example.com"))["codes"])
        ctx = browser.new_context(viewport={"width": 1280, "height": 900})
        sp = ctx.new_page()
        sp.on("console", on_console)
        sign_in(sp, "sofia.rossi@example.com")
        expect(sp.locator("#os-live")).to_contain_text(f"Your code {sofia_code}")
        add(sp, products["Stoneware Bowl"])
        panel = sp.locator(".os-savings")
        panel.locator("button", has_text=f"Use your code {sofia_code}").click()
        expect(panel).to_contain_text(f"Code {sofia_code} added.")
        expect(sp.locator("[data-os-total]")).to_have_text("€30.00")
        sp.screenshot(path=f"{SHOTS}/9-personal-code.png", full_page=True)
        ctx.close()
        guest = browser.new_page()
        add(guest, products["Stoneware Bowl"])
        guest.locator(".os-savings input[name=code]").fill(sofia_code)
        guest.locator(".os-savings form.os-codeform button").click()
        expect(guest.locator(".os-savings [role=alert]")).to_have_text("This code isn't valid.")
        guest.close()
        print("ok  personal code: one click for its owner, refused for anyone else")

        # 9. Edge cases: conditional alternatives, old product page designs, API failures.
        cond1 = admin("POST", "/api/discounts", {"name": "E2E min qty", "label": "Buy 3", "target": {"type": "products", "productIds": [products["Salt Cellar"]["id"]]}, "effect": {"type": "percent", "bp": 3000}, "conditions": {"minQty": 3}})
        cond2 = admin("POST", "/api/discounts", {"name": "E2E min order", "label": "Big basket", "target": {"type": "products", "productIds": [products["Salt Cellar"]["id"]]}, "effect": {"type": "percent", "bp": 2500}, "conditions": {"minSubtotalCents": 20000}})
        page.goto(f'{BASE}/shop/product/{products["Salt Cellar"]["id"]}')
        box = page.locator("[data-os-offers]")
        expect(box).to_contain_text("When you buy 3 or more")
        expect(box).to_contain_text("On orders from €200.00")
        for d in (cond1, cond2): admin("POST", f"/api/discounts/{d['id']}/archive")
        print("ok  offers with conditions are explained on the product page")

        # a product page designed before the Offers widget existed: the script adds the box under the price
        pages_list = admin("GET", "/api/pages")
        prod_page = next(x for x in pages_list if x.get("system") == "product")
        full = admin("GET", f"/api/pages/{prod_page['id']}")
        strip = lambda ns: [{**n, "children": strip(n["children"])} if n.get("children") else n for n in ns if n["type"] != "productOffers"]
        admin("PUT", f"/api/pages/{prod_page['id']}", {"slug": full["slug"], "title": full["title"], "theme": full["theme"], "layout": full["layout"], "nodes": strip(full["nodes"])})
        page.goto(f'{BASE}/shop/product/{products["Bud Vase"]["id"]}')
        expect(page.locator(".os-price + [data-os-offers]")).to_contain_text("Clearance price")
        admin("PUT", f"/api/pages/{prod_page['id']}", {"slug": full["slug"], "title": full["title"], "theme": full["theme"], "layout": full["layout"], "nodes": full["nodes"]})
        print("ok  older product page designs still show offers")

        # the API is down: list prices stay, the account page says offers still apply
        ctx = browser.new_context()
        down = ctx.new_page()
        down.on("console", lambda m: problems.append(f"console {m.type}: {m.text}") if m.type == "error" and "fonts.g" not in ((m.location or {}).get("url", "")) and not re.search(r"status of (401|500)", m.text) and "ERR_FAILED" not in m.text else None)
        sign_in(down, "jonas.weber@example.com")
        down.route("**/api/shop/account", lambda r: r.fulfill(status=500, body="{}"))
        down.route("**/api/shop/prices*", lambda r: r.abort())
        down.goto(f"{BASE}/shop/account")
        expect(down.get_by_role("alert")).to_have_text("Something went wrong. Please try again.")
        down.goto(f"{BASE}/shop")
        expect(down.locator(f'[data-os-price="{products["Linen Mug"]["id"]}"]')).to_have_text("€24.00")
        ctx.close()
        print("ok  when the API fails, list prices stay and the account page says so")

        # 10. Without JavaScript: everything up to the cart, with list prices, and a note there.
        ctx = browser.new_context(java_script_enabled=False)
        p2 = ctx.new_page()
        p2.goto(f"{BASE}/shop")
        expect(p2.locator(f'[data-os-price="{products["Linen Mug"]["id"]}"]')).to_have_text("€24.00")
        p2.goto(f"{BASE}/shop/cart")
        assert "Please turn on JavaScript" in p2.content()
        ctx.close()
        print("ok  without JavaScript: list prices, and the cart says what it needs")
        browser.close()

    if problems:
        print("\n".join(problems)); sys.exit("FAILED: console errors or CSP violations")
    print("PASSED: no console errors, no CSP violations")

if __name__ == "__main__": main()
