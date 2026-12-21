#!/usr/bin/env python3
"""Browser test of "Shop pages and checkout" in docs/test-guide.md, row by row: the same clicks, the same expectations.

    API=http://localhost:3100 BO=http://localhost:4300 python3 scripts/e2e-checkout.py

Needs the API, the backoffice and the pretend carrier (node examples/demo-carrier/server.mjs) running, a shop fresh from
seed-demo.py and seed-pages.ts, and no addons. It PLACES ORDERS and changes settings: use a throw-away instance. Fails on
any console error it doesn't cause on purpose, and on any violation of the Content-Security-Policy.
"""
import json, os, re, sys, urllib.request
from playwright.sync_api import sync_playwright, expect

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
API, BO, CARRIER = os.environ.get("API", "http://localhost:3100"), os.environ.get("BO", "http://localhost:4300"), "http://localhost:4010"
ZIPS = os.environ.get("ZIPS", os.path.join(ROOT, "docs", "test-guide", "addons"))
SHOTS = os.environ.get("SHOTS", "/tmp/e2e-shots"); os.makedirs(SHOTS, exist_ok=True)
ENV = dict(l.strip().split("=", 1) for l in open(os.path.join(ROOT, ".env.demo")) if "=" in l and not l.startswith("#"))
OWNER = (os.environ.get("OWNER") or ENV["ADMIN_EMAIL"], os.environ.get("OWNER_PASSWORD") or ENV["ADMIN_PASSWORD"])
problems = []

def watch(page):
    def on_console(m):
        url = (m.location or {}).get("url", "")
        # Expected: web fonts (this may run offline), answers to what this test does wrong on purpose, and a directive
        # browsers don't know yet (addon frames).
        if m.type != "error" or re.search(r"fonts\.(googleapis|gstatic)\.com", url) or re.search(r"status of (400|401|404|409|422|503)", m.text) or "'webrtc'" in m.text: return
        problems.append(f"console: {m.text} ({url})")
    page.on("console", on_console); page.on("pageerror", lambda e: problems.append(f"page error: {e}"))
    page.set_default_timeout(20_000)
    return page
def ok(*rows): print("ok ", *rows, flush=True)

def main():
    only = sys.argv[1:]  # parts to run, e.g. "SP-A CO-C"; none: all
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        ctx = browser.new_context(viewport={"width": 1280, "height": 1000}); shop = watch(ctx.new_page())
        boctx = browser.new_context(viewport={"width": 1440, "height": 1000}); bo = watch(boctx.new_page())
        carrier = watch(browser.new_page())
        live, total = shop.locator("#os-live"), shop.locator("[data-os-total]")
        go = lambda: shop.get_by_role("button", name="Continue")
        step = lambda id: shop.locator(f"[data-os-step='{id}']")

        def sign_in(page, email, password):
            page.goto(f"{BO}/login"); page.locator("input[type=email]").fill(email); page.locator("input[type=password]").fill(password); page.keyboard.press("Enter")
            page.wait_for_url(lambda u: "/login" not in u)
        def shop_of(page, name, qty=None, title="Mugs & cups"):
            """Opens a product from the shop's list and puts it in the cart."""
            page.goto(f"{API}/search?q={name.replace(' ', '+')}"); page.locator(".os-pc", has_text=name).first.click(); expect(page.locator("h1")).to_have_text(name)
            if qty: page.locator("input[name=qty]").fill(str(qty))
            page.get_by_role("button", name="Add to cart").click()
            expect(page.locator(".os-added")).to_contain_text("View cart")
        def empty():
            shop.goto(f"{API}/shop/cart"); shop.wait_for_timeout(400)
            while shop.get_by_role("button", name="Remove").count(): shop.get_by_role("button", name="Remove").first.click(); shop.wait_for_timeout(300)
        def cart_of(name, qty): empty(); shop_of(shop, name, qty); shop.get_by_role("link", name="View cart").click(); expect(shop.locator("[data-os-line]")).to_have_count(1)
        def open_checkout(page=None): (page or shop).goto(f"{API}/shop/checkout"); expect((page or shop).locator("[data-os-step]").first).to_be_visible()
        def details(page=None, name="Ann Silva", email="ann@example.com"):
            p = page or shop
            p.get_by_label("Full name").fill(name)
            if email: p.get_by_label("Email").fill(email)
            p.get_by_role("button", name="Continue").click(); expect(p.get_by_label("Country")).to_be_visible()
        def address(country="PT", line="Rua das Flores 12", postcode="1200-192", city="Lisbon", page=None):
            p = page or shop
            p.get_by_label("Country").select_option(country); p.get_by_label("Address", exact=True).fill(line); p.get_by_label("Postcode").fill(postcode); p.get_by_label("Town or city").fill(city)
            p.get_by_role("button", name="Continue").click()
        def past_address():
            """The checkout after its first two steps. What was typed is kept with the cart until it is ordered."""
            open_checkout()
            if shop.get_by_label("Full name").count(): details()
            if shop.get_by_label("Country").count(): address()
        def product(name, edit):
            bo.goto(f"{BO}/products?q={name.replace(' ', '%20')}"); bo.locator("tbody tr", has_text=name).first.get_by_role("button", name="Edit").click()
            bo.locator(".drawer input[name=price]").wait_for(); edit(); bo.locator(".drawer-f .primary").click(); expect(bo.locator(".drawer")).to_have_count(0)
        def publish():
            bo.get_by_role("button", name="Publish", exact=True).click(); expect(bo.locator(".status")).to_have_text("Published")
        def design(card):
            bo.goto(f"{BO}/pages"); bo.locator(".pcard", has_text=card).first.get_by_role("link", name="Edit design").click(); bo.frame_locator("iframe[title='Page canvas']").locator("[data-node]").first.wait_for()
        def install(zip, upgrade=False):
            bo.goto(f"{BO}/addons"); bo.locator("input[type=file]").set_input_files(os.path.join(ZIPS, zip))
            bo.locator(".drawer, .review, dialog, section").filter(has_text=re.compile("can do|What it can")).first.wait_for()
            for c in bo.locator("input[type=checkbox]:visible").all(): c.check()
            bo.get_by_role("button", name=re.compile(r"^(Install|Upgrade|Replace|Go back)")).last.click()
            expect(bo.locator(".ok-msg, app-addon-settings form").first).to_be_visible()  # back on the list, or on its page to fill in its settings
        def site(state): bo.goto(f"{BO}/pages"); expect(bo.locator("app-site-status .pill")).to_have_text(state, timeout=90_000)
        def mode(name): carrier.goto(CARRIER); carrier.get_by_role("button", name=name).click(); expect(carrier.locator("button.on")).to_contain_text(name)
        def setting(label, value): bo.goto(f"{BO}/settings"); bo.locator(".inco", has_text=label).locator("select").select_option(label=value); expect(bo.get_by_text("Saved.")).to_be_visible()
        run = lambda part: not only or part in only
        sign_in(bo, *OWNER)
        def parts():

            # ------------------------------------------------------------------------------ SP-A
            if run("SP-A"):
                shop.goto(API)
                expect(shop.locator("h1")).to_have_text("Hand-glazed ceramics for slow mornings.")
                for t in ["Maison Dune", "Shop", "Search", "Account", "Cart"]: expect(shop.locator("header")).to_contain_text(t)
                expect(shop.locator("footer")).to_be_visible(); ok("A1")
                shop.locator("header").get_by_role("link", name="Shop").click(); shop.get_by_role("link", name="Mugs & cups").click()
                mug = shop.locator(".os-pc", has_text="Linen Mug")
                expect(mug).to_contain_text("€19.20"); expect(mug.locator("s")).to_contain_text("€24.00"); expect(mug).to_contain_text("−20%"); ok("A2")
                before = shop.locator("[data-os-count]").inner_text()
                shop.get_by_label("In stock").check(); shop.wait_for_url(re.compile(r"\?stock=in$")); shop.locator(".os-chip", has_text="In stock").click(); expect(shop.locator("[data-os-count]")).to_have_text(before); ok("A3")
                shop.locator(".os-pc", has_text="Linen Mug").click(); shop.locator("input[name=qty]").fill("2"); shop.get_by_role("button", name="Add to cart").click()
                expect(shop.locator(".os-added")).to_have_text("✓ 2 added to your cart. View cart"); expect(shop.locator("[data-os-cart-count]")).to_have_text("2"); ok("A4")
                source = urllib.request.urlopen(shop.url).read().decode()
                assert "19.20" not in source and "24.00" in source; ok("A6")
                shop.goto(f"{API}/shop/nothing"); expect(shop.locator("h1")).to_have_text("Page not found"); expect(shop.locator("header")).to_contain_text("Maison Dune"); ok("A5")

            # ------------------------------------------------------------------------------ SP-B
            if run("SP-B"):
                bo.goto(f"{BO}/pages"); expect(bo.locator("app-site-status")).to_contain_text("Up to date")
                for t in ["Header", "Footer"]: expect(bo.locator(".pcard .ptitle b", has_text=t)).to_be_visible()
                ok("B1")
                design("The top of every page"); canvas = bo.frame_locator("iframe[title='Page canvas']")
                canvas.get_by_text("Shop", exact=True).click(); bo.locator("os-inspector input").first.wait_for()
                bo.locator("os-inspector").get_by_label("Label", exact=True).first.fill("Catalogue"); publish()
                for path in ["/", "/shop", "/shop/cart"]: shop.goto(API + path); expect(shop.locator("header")).to_contain_text("Catalogue")
                ok("B2")
                product("Linen Mug", lambda: bo.locator("input[name=price]").fill("26")); shop.wait_for_timeout(1000)
                shop.goto(f"{API}/shop/category/mugs"); expect(shop.locator(".os-pc", has_text="Linen Mug")).to_contain_text("€20.80"); expect(shop.locator(".os-pc", has_text="Linen Mug")).to_contain_text("€26.00")
                shop.locator(".os-pc", has_text="Linen Mug").click(); expect(shop.locator(".os-price")).to_contain_text("€20.80"); url = shop.url; ok("B3")
                visible = lambda: bo.locator(".drawer label.sw", has_text="Visible in the shop").click()
                product("Linen Mug", visible); shop.wait_for_timeout(1000)
                shop.goto(url); expect(shop.locator("h1")).to_have_text("Page not found"); shop.goto(f"{API}/shop/category/mugs"); expect(shop.locator(".os-pc", has_text="Linen Mug")).to_have_count(0)
                product("Linen Mug", visible); shop.wait_for_timeout(1000); shop.goto(url); expect(shop.locator("h1")).to_have_text("Linen Mug"); ok("B4")
                colour = lambda path: (shop.goto(API + path), shop.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--primary')"))[1]
                design("Front page"); preset = lambda n: bo.locator(".preset", has_text=n).click()
                preset("Ember"); publish(); assert colour("/") == colour("/shop/cart") == "#E4442B"; ok("B5")
                sw = lambda n: bo.locator("os-switch label", has_text=n).click()
                sw("Use your shop's"); preset("Moss"); publish(); assert (colour("/"), colour("/shop")) == ("#2F6B4F", "#E4442B"); ok("B6")
                sw("Use your shop's"); preset("Moss"); publish(); assert colour("/") == colour("/shop") == "#2F6B4F"; ok("B7")
                sw("Show your shop's header and footer"); publish(); shop.goto(API); expect(shop.locator("header")).to_have_count(0); shop.goto(f"{API}/shop"); expect(shop.locator("header")).to_have_count(1)
                sw("Show your shop's header and footer"); publish(); shop.goto(API); expect(shop.locator("header")).to_have_count(1); ok("B8")
                def named(field, value):
                    bo.goto(f"{BO}/settings"); bo.locator("app-shop-settings select[name=currency] option").nth(5).wait_for(state="attached")
                    if field == "name": bo.locator("input[name=name]").fill(value)
                    else: bo.locator("select[name=currency]").select_option(label=next(o for o in bo.locator("select[name=currency] option").all_inner_texts() if o.startswith(value)))
                    if field != "name" and value == "GBP": expect(bo.locator("app-shop-settings")).to_contain_text("Nothing is converted")
                    bo.locator("app-shop-settings").get_by_role("button", name="Save", exact=True).click(); expect(bo.locator("app-shop-settings [role=status]")).to_be_visible(); shop.wait_for_timeout(1200)
                named("name", "Dune & Co"); shop.goto(f"{API}/shop"); expect(shop.locator("header")).to_contain_text("Dune & Co"); expect(shop).to_have_title("All products · Dune & Co"); named("name", "Maison Dune"); ok("B9")
                named("currency", "GBP"); shop.goto(url); expect(shop.locator(".os-price")).to_contain_text("£20.80"); bo.goto(f"{BO}/products"); expect(bo.locator("tbody")).to_contain_text("£")
                named("currency", "EUR"); shop.goto(url); expect(shop.locator(".os-price")).to_contain_text("€20.80"); ok("B10")
                bo.goto(f"{BO}/pages"); bo.get_by_role("button", name="+ New page").click(); bo.locator("input[name=title]").fill("About us"); bo.get_by_role("button", name="Create and open builder").click()
                bo.wait_for_url(re.compile(r"/pages/[0-9a-f-]+$")); bo.frame_locator("iframe[title='Page canvas']").locator("[data-node]").first.wait_for(); publish()
                shop.goto(f"{API}/s/about-us"); expect(shop.locator("header")).to_contain_text("Catalogue"); ok("B11")
                c2 = browser.new_context(); dana = watch(c2.new_page()); sign_in(dana, "dana@maison-dune.test", "dune-staff-2026"); dana.goto(f"{BO}/pages")
                expect(dana.locator("app-site-status")).to_contain_text("Up to date"); expect(dana.locator("aside.side")).not_to_contain_text("Settings"); c2.close(); ok("B12")

            # ------------------------------------------------------------------------------ CO-A
            if run("CO-A"):
                cart_of("Linen Mug", 2)
                shop.get_by_role("button", name="One more Linen Mug").click(); expect(shop.get_by_label("Quantity of Linen Mug")).to_have_value("3"); ok("C1")
                box = shop.get_by_label("Quantity of Linen Mug"); box.fill("999"); box.press("Enter"); expect(shop.get_by_role("alert")).to_contain_text(re.compile(r"Only \d+ left, and 3 are in your cart")); expect(box).to_have_value("3"); ok("C2")
                shop.get_by_label("Discount code").fill("nope"); shop.get_by_role("button", name="Apply").click(); expect(shop.get_by_role("alert").last).to_have_text("This code isn't valid."); ok("C3")
                shop.get_by_role("link", name="Checkout", exact=True).click(); go().click(); expect(live).to_contain_text("Full name is required"); expect(live).to_contain_text("Email is required"); ok("C4")
                shop.get_by_label("Email").fill("abc"); go().click(); expect(live).to_contain_text("Email must be an email address"); ok("C5")
                details(); expect(step("contact")).to_contain_text("✓"); ok("C6")
                address(postcode=""); expect(live).to_contain_text("Postcode is required"); ok("C7")
                shop.get_by_label("Postcode").fill("1200-192"); go().click(); place = shop.get_by_role("button", name=re.compile("Place order for")); expect(place).to_contain_text(total.inner_text()); ok("C8")
                shop.reload(); expect(place).to_be_visible(); expect(step("address")).to_contain_text("1200-192 Lisbon"); ok("C9")
                step("contact").get_by_role("button").click(); shop.get_by_label("Full name").fill("Ann M. Silva"); go().click(); expect(place).to_be_visible(); expect(step("contact")).to_contain_text("Ann M. Silva"); ok("C10")
                shop.screenshot(path=f"{SHOTS}/co-review.png", full_page=True)
                was = total.inner_text(); product("Linen Mug", lambda: bo.locator("input[name=price]").fill("28"))
                place.click(); expect(shop.get_by_role("alert")).to_contain_text("Your total has changed since you last saw it"); expect(total).not_to_have_text(was); now = total.inner_text(); expect(place).to_contain_text(now); ok("C11")
                place.click(); expect(shop.locator("h1")).to_have_text("Thank you, Ann M. Silva!"); expect(total).to_have_text(now); expect(live).to_contain_text("Rua das Flores 12"); expect(shop.locator("[data-os-cart-count]")).to_be_hidden(); ok("C12")
                shop.go_back(); shop.wait_for_timeout(500); shop.reload(); expect(live).to_contain_text("Your cart is empty."); ok("C13")
                bo.goto(f"{BO}/orders"); bo.locator("tbody tr").first.locator("a.cell-main").click(); expect(bo.locator("main")).to_contain_text("Ann M. Silva"); expect(bo.locator("main")).to_contain_text(now); expect(bo.locator("main")).to_contain_text("1200-192 Lisbon"); ok("C14")

            # ------------------------------------------------------------------------------ CO-B
            if run("CO-B"):
                c2 = browser.new_context(viewport={"width": 1280, "height": 1000}); j = watch(c2.new_page())
                j.goto(f"{API}/shop/account"); j.get_by_label("Email").fill("jonas.weber@example.com"); j.get_by_label("Password").fill("dune-demo-2026"); j.get_by_role("button", name="Sign in").click()
                expect(j.locator("#os-live")).to_contain_text("Hello, Jonas Weber"); expect(j.locator("#os-live")).to_contain_text("Trade price"); ok("P1")
                shop_of(j, "Linen Mug"); open_checkout(j); expect(j.get_by_label("Full name")).to_have_value("Jonas Weber"); expect(j.get_by_label("Email")).to_have_count(0); expect(j.locator("[data-os-total]")).to_have_text("€15.00"); ok("P2")
                j.get_by_role("button", name="Continue").click(); address(page=j, line="Kastanienallee 71"); j.get_by_role("button", name="Place order for").click(); expect(j.locator("h1")).to_contain_text("Thank you, Jonas Weber")
                shop_of(j, "Linen Mug"); open_checkout(j); j.get_by_role("button", name="Continue").click(); expect(j.get_by_label("Address", exact=True)).to_have_value("Kastanienallee 71"); ok("P3")
                j.goto(f"{API}/shop/account"); expect(j.locator("#os-live")).to_contain_text("Trade mug price"); expect(j.locator("#os-live")).to_contain_text("Received"); c2.close(); ok("P4")
                product("Bud Vase", lambda: bo.locator("input[name=stock]").fill("1")); empty(); shop_of(shop, "Bud Vase")
                c3 = browser.new_context(viewport={"width": 1280, "height": 1000}); o = watch(c3.new_page()); shop_of(o, "Bud Vase"); open_checkout(o); details(o, "Bob", "bob@example.com"); address(page=o); o.get_by_role("button", name="Place order for").click(); expect(o.locator("h1")).to_contain_text("Thank you, Bob"); c3.close()
                shop.goto(f"{API}/shop/cart"); expect(live).to_contain_text("Sold out. Please remove it."); expect(shop.get_by_role("button", name="Checkout")).to_be_disabled(); ok("P5")

            # ------------------------------------------------------------------------------ CO-C
            delivery = "acme.parcel:delivery"
            if run("CO-C"):
                mode("Working")
                bo.goto(f"{BO}/addons"); bo.locator("input[type=file]").set_input_files(os.path.join(ZIPS, "1-acme.parcel-1.0.0.zip")); expect(bo.locator("main")).to_contain_text("Add steps to the checkout"); expect(bo.locator("main")).to_contain_text("Add amounts to the order total"); ok("D1")
                install("1-acme.parcel-1.0.0.zip"); bo.locator("input[name=apiKey]").fill("acme-demo-key"); bo.locator("input[name=senderEmail]").fill("shop@maison-dune.test"); bo.get_by_role("button", name="Save settings").click(); expect(bo.locator("main")).to_contain_text("Settings saved"); ok("D2")
                cart_of("Linen Mug", 1); expect(live).to_contain_text("Delivery and other costs are added in the checkout."); ok("D3")
                past_address(); expect(step(delivery)).to_contain_text("Standard"); expect(step(delivery)).to_contain_text("€4.90"); expect(step(delivery)).to_contain_text("€10.40"); ok("D4")
                go().click(); expect(live).to_contain_text("Service is required"); ok("D5")
                shop.get_by_label("Express").check(); shop.get_by_label("Note for the driver").fill("Ring twice"); go().click(); summary = shop.locator(".os-summary"); expect(summary).to_contain_text("Delivery, express"); expect(summary).to_contain_text("€10.40"); ok("D6")
                change = lambda id: step(id).get_by_role("button").click()
                change("address"); address("FR", postcode="75001", city="Paris"); expect(step(delivery)).to_contain_text("Something changed. Please check this again."); expect(step(delivery)).to_contain_text("€9.90"); expect(step(delivery)).not_to_contain_text("Express"); ok("D7")
                change("address"); address("AQ", postcode="1", city="McMurdo"); expect(step(delivery)).to_contain_text("Acme doesn't deliver to this country."); expect(shop.get_by_role("button", name="Place order")).to_have_count(0); ok("D8")
                change("address"); address(); expect(step(delivery)).to_contain_text("Express"); shop.get_by_role("button", name="Place order for").click(); expect(shop.locator("h1")).to_contain_text("Thank you"); expect(live).to_contain_text("Delivery, express"); ok("D9")
                bo.goto(f"{BO}/orders"); bo.locator("tbody tr").first.locator("a.cell-main").click(); main_ = bo.locator("main"); expect(main_).to_contain_text("Delivery, express"); expect(main_).to_contain_text("Ring twice"); carrier.goto(CARRIER); expect(carrier.locator("table").first).to_contain_text("express"); ok("D10")
                product("Linen Mug", lambda: bo.locator("[name='acme.parcel.weight'], input[name*=weight]").first.fill("1500")); cart_of("Linen Mug", 2); past_address(); expect(step(delivery)).to_contain_text("€6.90"); ok("D11")
                bo.goto(f"{BO}/insights"); expect(bo.locator("main")).to_contain_text("Revenue from products"); expect(bo.locator(".charges")).to_contain_text("Delivery"); ok("D12")

                mode("Down"); cart_of("Linen Mug", 3); past_address(); expect(live).to_contain_text("We can't work out everything for your order right now."); expect(shop.get_by_role("button", name="Place order")).to_be_disabled(); ok("D13")
                setting("Acme Parcel", "Take orders without it"); shop.reload(); shop.get_by_role("button", name="Place order for").click(); expect(shop.locator("h1")).to_contain_text("Thank you")
                bo.goto(f"{BO}/orders"); bo.locator("tbody tr").first.locator("a.cell-main").click(); expect(bo.locator("main")).to_contain_text("acme.parcel didn't answer"); ok("D14")
                setting("Acme Parcel", "Nobody can order until it does"); bo.goto(f"{BO}/addons/acme.parcel"); bo.locator("[name=priceWithoutAcme]").fill("6.9"); bo.get_by_role("button", name="Save settings").click(); bo.get_by_role("button", name="Save anyway").click(); expect(bo.locator("main")).to_contain_text("Settings saved")
                cart_of("Linen Mug", 4); past_address(); expect(step(delivery)).to_contain_text("€6.90"); expect(step(delivery)).not_to_contain_text("Express"); ok("D15")
                mode("Very slow"); cart_of("Linen Mug", 5); shop.goto(f"{API}/shop/checkout"); expect(live).to_contain_text("Loading…"); expect(step(delivery)).to_contain_text("€6.90", timeout=15_000); mode("Working"); ok("D16")
                bo.goto(f"{BO}/settings"); bo.get_by_label("Only some").check(); bo.locator("select.add").select_option("PT"); expect(bo.locator(".chip", has_text="Portugal")).to_be_visible(); bo.locator("select.add").select_option("ES"); expect(bo.locator(".chip", has_text="Spain")).to_be_visible()
                shop.reload(); change("address"); expect(shop.get_by_label("Country").locator("option")).to_have_text(["Please choose", "Portugal", "Spain"])
                bo.get_by_label("Everywhere").check(); expect(bo.locator("app-shop-settings")).to_contain_text("you deliver everywhere"); ok("D17")

            # ------------------------------------------------------------------------------ CO-D
            gift = "acme.gift:wrapping"
            if run("CO-D"):
                bo.goto(f"{BO}/addons"); bo.locator("input[type=file]").set_input_files(os.path.join(ZIPS, "7-acme.gift-1.0.0.zip")); expect(bo.locator("main")).to_contain_text("Its code runs in your customers' browsers"); install("7-acme.gift-1.0.0.zip"); ok("E1")
                site("Up to date"); ok("E2")
                cart_of("Linen Mug", 1); past_address(); shop.get_by_label("Standard").check(); go().click(); shop.get_by_text("Night blue").click(); shop.get_by_label("Text on the card").fill("For you"); expect(shop.locator(".preview")).to_contain_text("For you"); shop.screenshot(path=f"{SHOTS}/co-gift.png", full_page=True); ok("E3")
                shop.get_by_role("button", name="Wrap it for €2.50").click(); expect(shop.locator(".os-summary")).to_contain_text("Gift wrapping, night blue"); shop.get_by_role("button", name="Place order for").click(); expect(live).to_contain_text("For you")
                bo.goto(f"{BO}/orders"); bo.locator("tbody tr").first.locator("a.cell-main").click(); expect(bo.locator("main")).to_contain_text("Gift wrapping, night blue"); expect(bo.locator("main")).to_contain_text("For you"); ok("E4")
                install("8-acme.gift-1.1.0-broken-component.zip"); site("Problem"); expect(bo.locator("main")).to_contain_text("acme.gift/shop/Wrapping.svelte:"); expect(bo.locator("main")).to_contain_text("Visitors still have the earlier pages, with your newest content"); bo.screenshot(path=f"{SHOTS}/co-broken.png"); ok("E5")
                cart_of("Linen Mug", 1); past_address(); shop.get_by_label("Standard").check(); go().click(); expect(shop.get_by_text("Night blue")).to_be_visible()
                product("Speckle Mug", lambda: bo.locator("input[name=price]").fill("23")); shop.wait_for_timeout(1500); shop.goto(f"{API}/search?q=speckle"); expect(shop.locator(".os-pc", has_text="Speckle Mug")).to_contain_text("€23.00"); ok("E6")
                install("7-acme.gift-1.0.0.zip"); site("Up to date"); ok("E7")

            # ------------------------------------------------------------------------------ CO-E
            if run("CO-E"):
                bo.goto(f"{BO}/addons"); bo.locator("input[type=file]").set_input_files(os.path.join(ZIPS, "9-acme.pickup-1.0.0.zip")); expect(bo.locator("main")).to_contain_text("If it stops working, customers may not be able to order"); install("9-acme.pickup-1.0.0.zip"); ok("F1")
                # A private window: the checkout starts empty.
                c4 = browser.new_context(viewport={"width": 1280, "height": 1000}); f = watch(c4.new_page()); seen = f.locator("#os-live"); on = lambda: f.get_by_role("button", name="Continue").click()
                shop_of(f, "Linen Mug"); open_checkout(f); f.get_by_label("Full name").fill("Ann"); f.get_by_label("Email").fill("ann@example.com"); on()
                expect(seen).to_contain_text("Where do you collect it?"); expect(seen).not_to_contain_text("Delivery address"); ok("F2")
                f.get_by_label("Maison Dune Ribeira").check(); on(); expect(f.locator(f"[data-os-step='{delivery}']")).to_contain_text("€"); ok("F3")
                f.get_by_label("Standard").check(); on(); f.get_by_role("button", name="Without wrapping").click(); f.get_by_role("button", name="Place order for").click(); expect(seen).to_contain_text("4050-509 Porto"); ok("F4")
                bo.goto(f"{BO}/addons/acme.pickup"); bo.get_by_role("button", name="Turn off").click(); bo.get_by_role("button", name="Turn on").wait_for()
                shop_of(f, "Linen Mug"); open_checkout(f); expect(seen).to_contain_text("Delivery address"); c4.close(); ok("F5")
        try: parts()
        except Exception:
            for name, pg in (("shop", shop), ("backoffice", bo), ("carrier", carrier)): pg.screenshot(path=f"{SHOTS}/failed-{name}.png")
            print("\n".join(problems)); raise
        browser.close()
    if problems: print("\n".join(problems)); sys.exit("FAILED: console errors or CSP violations")
    print("PASSED: every row, no console errors, no CSP violations")

if __name__ == "__main__": main()
