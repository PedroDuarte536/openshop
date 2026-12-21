#!/usr/bin/env python3
"""Browser test of docs/test-guide/step-6… to step-9b…: the same clicks and the same expectations, row by row.

    API=http://localhost:3100 BO=http://localhost:4300 python3 scripts/e2e-addons.py 6     (then 7, 8, 9a, 9b)

Each guide starts with a shop fresh from seed-demo.py and seed-pages.ts, without addons: use a throw-away instance and put
its data back in between. Step 6 needs the pretend carrier (node examples/demo-carrier/server.mjs). Step 9b
needs a PostgreSQL and a MongoDB (or packages/db/test/pretend-mongo.ts). Fails on any console error it doesn't cause on
purpose.
"""
import json, os, re, subprocess, sys, time
from playwright.sync_api import sync_playwright, expect

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
API, BO, CARRIER = os.environ.get("API", "http://localhost:3100"), os.environ.get("BO", "http://localhost:4300"), "http://localhost:4010"
ZIPS = os.environ.get("ZIPS", os.path.join(ROOT, "docs", "test-guide", "addons"))
SHOTS = os.environ.get("SHOTS", "/tmp/e2e-shots"); os.makedirs(SHOTS, exist_ok=True)
ENV = dict(l.strip().split("=", 1) for l in open(os.path.join(ROOT, ".env.demo")) if "=" in l and not l.startswith("#")) if os.path.exists(os.path.join(ROOT, ".env.demo")) else os.environ
OWNER = (ENV["ADMIN_EMAIL"], ENV["ADMIN_PASSWORD"])
problems = []

def watch(page):
    def on_console(m):
        url = (m.location or {}).get("url", "")
        if m.type != "error" or re.search(r"fonts\.(googleapis|gstatic)\.com", url) or re.search(r"status of (400|401|403|404|409|422)", m.text) or "'webrtc'" in m.text: return
        problems.append(f"console: {m.text} ({url})")
    page.on("console", on_console); page.on("pageerror", lambda e: problems.append(f"page error: {e}")); page.set_default_timeout(20_000)
    return page
def ok(*rows): print("ok ", *rows, flush=True)

class Shop:
    """A visitor in a window of their own."""
    def __init__(self, browser): self.ctx = browser.new_context(viewport={"width": 1280, "height": 1000}, accept_downloads=True); self.p = watch(self.ctx.new_page()); self.live, self.sum = self.p.locator("#os-live"), self.p.locator(".os-summary")
    def put(self, name, qty=None):
        p = self.p
        p.goto(f"{API}/search?q={name.replace(' ', '+')}"); p.locator(".os-pc", has_text=name).first.click(); expect(p.locator("h1").first).to_contain_text(name)
        if qty: p.locator("input[name=qty]").fill(str(qty))
        p.locator("form[data-os-add] button").click(); expect(p.locator(".os-added")).to_contain_text("View cart")
    def cart(self): self.p.goto(f"{API}/shop/cart"); expect(self.live.locator("h1")).to_be_visible(); self.p.wait_for_timeout(250)
    def empty(self):
        self.cart()
        while self.p.locator("[data-os-line]").count():
            n = self.p.locator("[data-os-line]").count(); self.p.locator("[data-os-line]").first.get_by_role("button", name="Remove").click(); expect(self.p.locator("[data-os-line]")).to_have_count(n - 1)
    def only(self, *items): self.empty(); [self.put(*i) for i in items]; self.cart()
    def qty(self, name, n): box = self.p.get_by_label(f"Quantity of {name}"); box.fill(str(n)); box.press("Tab"); self.p.wait_for_timeout(500)
    def code(self, c): self.p.get_by_label("Discount code").fill(c); self.p.get_by_role("button", name="Apply").click(); self.p.wait_for_timeout(500)
    def go(self): self.p.get_by_role("button", name="Continue").click()
    def address(self, country="PT", line="Rua das Flores 12", postcode="1200-192", city="Lisbon"):
        p = self.p; p.get_by_label("Country").select_option(country); p.get_by_label("Address", exact=True).fill(line); p.get_by_label("Postcode").fill(postcode); p.get_by_label("Town or city").fill(city); self.go()
    def checkout(self, email="ann@example.com", **address):
        """To the first step that comes after the address."""
        p = self.p; p.goto(f"{API}/shop/checkout"); expect(p.locator("[data-os-step]").first).to_be_visible()
        if p.get_by_label("Full name").count():
            p.get_by_label("Full name").fill("Ann Silva")
            if p.get_by_label("Email").count(): p.get_by_label("Email").fill(email)
            self.go(); expect(p.get_by_label("Country")).to_be_visible()
        if p.get_by_label("Country").count(): self.address(**address)
        p.wait_for_timeout(400)
    def change(self, step): self.p.locator(f"[data-os-step='{step}']").get_by_role("button", name="Change").click()
    def card(self, title): return self.p.locator(".os-card", has=self.p.get_by_text(title, exact=True))
    def pick(self, title): self.card(title).locator("input").check(); self.go()
    def place(self, amount): self.p.get_by_role("button", name=f"Place order for {amount}", exact=True).click(); expect(self.p.locator("h1")).to_contain_text("Thank you")

class Back:
    def __init__(self, browser, who=OWNER):
        self.ctx = browser.new_context(viewport={"width": 1440, "height": 1000}, accept_downloads=True); self.p = p = watch(self.ctx.new_page()); self.main = p.locator("main")
        p.goto(f"{BO}/login"); p.locator("input[type=email]").fill(who[0]); p.locator("input[type=password]").fill(who[1]); p.keyboard.press("Enter"); p.wait_for_url(lambda u: "/login" not in u)
    def at(self, path): self.p.goto(f"{BO}{path}"); expect(self.p.locator("h1").first).to_be_visible(); self.p.wait_for_timeout(300)
    def button(self, name, exact=True): return self.p.get_by_role("button", name=name, exact=exact)
    def choose(self, zip): self.at("/addons"); self.p.locator("input[type=file]").set_input_files(os.path.join(ZIPS, zip)); expect(self.p.locator(".review")).to_be_visible()
    def install(self, zip, expected=None):
        self.choose(zip)
        for c in self.p.locator(".review input[type=checkbox]").all(): c.check()
        self.p.locator(".review .btn.primary").click()
        if expected: expect(self.p.locator(".alert").first).to_contain_text(expected, timeout=60_000)
        else: expect(self.p.locator(".ok-msg, app-addon-settings form, .danger-zone").first).to_be_visible(timeout=60_000)
    def published(self):
        for _ in range(90):
            s = self.p.request.get(f"{BO}/api/site", headers={"authorization": f"Bearer {self.p.evaluate('localStorage.getItem(`openshop.token`)')}"}).json()
            if s["state"] != "publishing": return s
            self.p.wait_for_timeout(1000)
        raise AssertionError("never published")
    def remove(self): self.p.locator(".danger-zone .btn.danger").click(); self.p.locator(".danger-zone .btn.danger").click(); expect(self.p.locator(".ok-msg")).to_contain_text("was removed")
    def offer(self, name): self.at("/discounts"); self.p.get_by_role("link", name=name, exact=True).click(); expect(self.p.locator("input[name=name]")).to_have_value(name)
    def save_offer(self): self.button("Save changes").click(); expect(self.p.get_by_text("Saved.")).to_be_visible()
    def product(self, name, **v):
        p = self.p; self.at(f"/products?q={name.replace(' ', '%20')}"); p.locator("tbody tr", has_text=name).first.get_by_role("button", name="Edit").click(); p.locator(".drawer input[name=price]").wait_for()
        for k, x in v.items(): e = p.locator(f".drawer [name$='{k}']"); e.select_option(label=x) if k == "pickupOnly" else e.fill(x)
        p.locator(".drawer-f .primary").click(); expect(p.locator(".drawer")).to_have_count(0)
    def frame(self): return self.p.frame_locator("app-addon-frame iframe, iframe")

# -------------------------------------------------------------------------------------------------------------- step 6
def step6(browser):
    bo, shop = Back(browser), Shop(browser); p = bo.p
    bo.install("1-acme.parcel-1.0.0.zip"); p.locator("input[name=apiKey]").fill("acme-demo-key"); p.locator("input[name=senderEmail]").fill("shop@example.com"); bo.button("Save settings").click(); expect(bo.main).to_contain_text("Settings saved"); expect(p.locator(".page-h .pill")).to_have_text("On"); ok("A1 A2")
    bo.at("/discounts"); p.get_by_role("link", name="Costs", exact=True).click(); row = lambda tag: p.locator(f"tr[data-cost='{tag}']")
    expect(row("delivery")).to_contain_text("Acme Parcel"); expect(row("delivery.standard")).to_contain_text("Standard"); expect(row("delivery.express")).to_contain_text("Express"); ok("A3")

    p.get_by_role("link", name="+ New offer").click(); expect(p.locator(".preset.on")).to_contain_text("Delivery and other costs"); box = lambda t: p.locator(".costs label", has_text=t).locator("input")
    expect(box("Delivery")).to_be_checked(); expect(p.locator(".seg .on", has_text="Free")).to_be_visible(); ok("B1")
    box("Delivery").uncheck(); box("Standard").check(); p.locator("input[name=name]").fill("Free delivery from 50"); p.locator("input[name=label]").fill("Free standard delivery from €50"); p.locator("input[name=minSub]").fill("50"); expect(p.locator("aside.ed-side tbody")).to_contain_text("Free")
    bo.button("Create offer").click(); expect(p.locator(".page-h")).to_contain_text("Running"); p.screenshot(path=f"{SHOTS}/6-offer.png", full_page=True); ok("B2 B3")
    shop.put("Stoneware Bowl"); shop.cart(); expect(shop.live).to_contain_text("Add €12.00 more for: Free standard delivery from €50"); shop.p.screenshot(path=f"{SHOTS}/6-cart.png"); ok("B4")
    shop.checkout(); expect(shop.card("Standard")).to_contain_text("€4.90"); expect(shop.card("Express")).to_contain_text("€10.40"); expect(shop.sum).to_contain_text("Add €12.00 more"); ok("B5")
    shop.cart(); shop.qty("Stoneware Bowl", 2); shop.checkout(); expect(shop.card("Standard").locator("s")).to_contain_text("€4.90"); expect(shop.card("Standard")).to_contain_text("Free"); expect(shop.card("Express").locator("s")).to_have_count(0); shop.p.screenshot(path=f"{SHOTS}/6-checkout.png"); ok("B6")
    shop.pick("Standard"); expect(shop.sum).to_contain_text("Free standard delivery from €50"); expect(shop.sum.locator("s")).to_contain_text("€4.90"); ok("B7"); shop.place("€76.00"); expect(shop.sum).to_contain_text("Free standard delivery from €50"); ok("B8")
    bo.at("/orders"); p.locator("tbody tr").first.locator("a.cell-main").click(); expect(bo.main).to_contain_text("Free standard delivery from €50: −€4.90"); expect(bo.main).to_contain_text("€76.00"); p.screenshot(path=f"{SHOTS}/6-order.png"); ok("B9")
    bo.at("/insights"); expect(p.locator("table.charges tbody tr").first).to_contain_text("Delivery"); expect(p.locator("table.charges tbody tr").first).to_contain_text("€4.90"); ok("B10")
    bo.at("/discounts/costs"); expect(row("delivery.standard")).to_contain_text("Free delivery from 50"); expect(row("delivery.standard")).to_contain_text("1 order, offers took off €4.90"); p.screenshot(path=f"{SHOTS}/6-costs.png"); ok("B11")
    shop.only(("Speckle Mug", 2), ("Dipping Bowl", 1)); expect(shop.sum).to_contain_text("€58.00"); expect(shop.sum).to_contain_text("−€8.80"); expect(shop.sum.locator("[data-os-total]")).to_have_text("€49.20"); expect(shop.live).to_contain_text("Add €0.80 more for: Free standard delivery from €50"); ok("B12")

    bo.at("/discounts/new"); p.locator(".preset", has_text="Voucher").click(); p.locator(".seg button", has_text="Delivery and other costs").click(); expect(box("Delivery")).to_be_checked(); expect(p.locator(".seg .on", has_text="Free")).to_be_visible(); ok("C1")
    for t in p.locator(".together input").all(): expect(t).to_be_checked()
    ok("C2")
    p.locator("input[name=name]").fill("FREESHIP"); p.locator("input[name=label]").fill("Free delivery"); bo.button("Create offer").click(); p.locator("input[name=code]").fill("FREESHIP"); bo.button("Add").click(); expect(p.locator("td.mono", has_text="FREESHIP")).to_be_visible(); ok("C3")
    shop.only(("Linen Mug",)); shop.code("freeship"); expect(shop.live).to_contain_text("Code FREESHIP is for delivery. You'll see it in the checkout."); ok("C4")
    shop.checkout(); expect(shop.card("Standard")).to_contain_text("Free"); expect(shop.card("Express").locator("s")).to_contain_text("€10.40"); shop.pick("Express"); expect(shop.p.get_by_role("button", name="Place order for €19.20", exact=True)).to_be_visible(); ok("C5")
    new = Shop(browser); new.put("Ramen Bowl"); new.cart(); new.code("FREESHIP"); new.code("WELCOME10"); expect(new.sum).to_contain_text("−€4.20"); expect(new.sum.locator("[data-os-total]")).to_have_text("€37.80"); expect(new.live).to_contain_text("Code FREESHIP added"); expect(new.live).to_contain_text("Code WELCOME10 added"); ok("C6")
    new.checkout("new@example.com"); new.pick("Standard"); expect(new.p.get_by_role("button", name="Place order for €37.80", exact=True)).to_be_visible(); expect(new.sum).to_contain_text("code FREESHIP"); ok("C7")
    new.cart(); new.code("MARTA10"); choice = new.live.locator("fieldset", has_text="Choose how to save"); expect(choice.locator("label")).to_have_count(2); expect(choice).to_contain_text("MARTA10"); expect(choice).to_contain_text("WELCOME10"); expect(choice).not_to_contain_text("FREESHIP"); new.p.screenshot(path=f"{SHOTS}/6-codes.png", full_page=True); ok("C8")

    bo.at("/discounts"); p.get_by_role("link", name="Groups", exact=True).click(); bo.button("+ New group").click(); p.locator("form input[name=name]").fill("Sale or free delivery"); pick = lambda t: p.locator(".picks label", has_text=t).locator("input"); pick("Winter sale – mugs").check(); pick("Free delivery from 50").check(); bo.button("Create group").click(); expect(p.locator("tbody")).to_contain_text("Sale or free delivery"); p.screenshot(path=f"{SHOTS}/6-group.png"); ok("D1")
    s = Shop(browser); s.put("Linen Mug", 4); s.checkout("dan@example.com"); s.pick("Standard"); c = s.sum.locator("fieldset"); expect(c).to_contain_text("Winter sale: total €81.70 (you save €19.20), best price"); expect(c).to_contain_text("Free standard delivery from €50: total €96.00"); s.p.screenshot(path=f"{SHOTS}/6-choice.png"); ok("D2")
    c.locator("label", has_text="Free standard").click(); expect(s.p.get_by_role("button", name="Place order for €96.00", exact=True)).to_be_visible(); c.locator("label", has_text="Winter sale").click(); expect(s.p.get_by_role("button", name="Place order for €81.70", exact=True)).to_be_visible(); ok("D3")
    bo.at("/discounts/simulate"); p.locator(".sim-row").first.wait_for()
    while p.locator(".sim-row button").count(): p.locator(".sim-row button").first.click()
    p.locator("app-product-picker input").fill("Linen Mug"); p.locator(".pick-row", has_text="Linen Mug").first.click(); p.locator(".sim-row input").fill("4"); bo.button("+ Add a cost").click(); p.locator(".sim-row select").select_option("delivery.standard"); p.locator(".sim-row .affix input").fill("4.90"); bo.button("Simulate").click()
    side = p.locator("aside.ed-side"); expect(side).to_contain_text("Total €81.70"); expect(side.locator("input[name=scenario]")).to_have_count(2); expect(side.locator("tr", has_text="Free delivery from 50")).to_contain_text("Not with Winter sale – mugs: only one of “Sale or free delivery”"); p.screenshot(path=f"{SHOTS}/6-simulator.png"); ok("D4")
    bo.at("/discounts/groups"); bo.button("Delete").click(); bo.button("Click to confirm").click(); expect(bo.main).to_contain_text("No groups yet"); both = s.p.get_by_role("button", name="Place order for €76.80", exact=True); s.p.reload(); expect(both).to_be_visible(); ok("D5")
    bo.offer("Free delivery from 50"); other = p.locator(".together label", has_text="Offers on products").locator("input"); other.uncheck(); bo.save_offer(); s.p.reload(); expect(s.sum.locator("fieldset")).to_contain_text("Winter sale: total €81.70"); ok("D6")
    other.check(); bo.save_offer(); s.p.reload(); expect(both).to_be_visible(); ok("D7")

    p.locator("details.except summary").click(); p.locator("details.except label", has_text="Trade buyers").locator("input").check(); bo.save_offer(); ok("E1")
    j = Shop(browser); j.p.goto(f"{API}/shop/account"); j.p.get_by_label("Email").fill("jonas.weber@example.com"); j.p.get_by_label("Password").fill("dune-demo-2026"); j.p.get_by_role("button", name="Sign in").click(); expect(j.p.locator("h1")).to_contain_text("Jonas")
    j.put("Stoneware Bowl", 3); j.checkout(); expect(j.sum.locator("[data-os-total]")).to_have_text("€79.80"); expect(j.card("Standard")).to_contain_text("€4.90"); expect(j.card("Standard").locator("s")).to_have_count(0)
    g = Shop(browser); g.put("Stoneware Bowl", 3); g.checkout("g@example.com"); expect(g.card("Standard")).to_contain_text("Free"); ok("E2")
    bo.at("/addons/acme.parcel"); z = p.locator(".danger-zone"); expect(z).to_contain_text("costs that only Acme Parcel adds"); expect(z).to_contain_text("FREESHIP"); expect(z).to_contain_text("Free delivery from 50"); p.screenshot(path=f"{SHOTS}/6-remove.png", full_page=True); ok("E3"); bo.remove(); ok("E4")
    bo.at("/discounts"); tr = lambda n: p.locator("tbody tr", has_text=n); expect(tr("FREESHIP")).to_contain_text("Resting"); expect(tr("Free delivery from 50")).to_contain_text("nothing adds Delivery, standard now"); p.get_by_label("Filter by status").select_option("resting"); expect(p.locator("tbody tr")).to_have_count(2); p.screenshot(path=f"{SHOTS}/6-resting.png"); ok("E5")
    shop.only(("Linen Mug",)); expect(shop.live).to_contain_text("Code FREESHIP is for delivery, and there is none on this order."); shop.checkout(); expect(shop.p.locator("[data-os-step]")).to_have_count(3); ok("E6")
    bo.at("/discounts/costs"); expect(row("delivery")).to_contain_text("Nothing now (last: Acme Parcel)"); ok("E7")
    bo.install("13-openshop.delivery-1.1.0.zip"); p.get_by_role("link", name="Delivery prices").click(); f = bo.frame(); f.get_by_label("Express delivery there").fill("9.90"); f.get_by_role("button", name="Fill in").click(); f.get_by_role("button", name="Save").click(); expect(f.locator("#done")).to_have_text("Saved. The checkout uses it now."); ok("E8")
    bo.at("/discounts"); expect(tr("FREESHIP")).to_contain_text("Running"); expect(tr("Free delivery from 50")).to_contain_text("Running"); shop.checkout(); expect(shop.card("Express")).to_contain_text("Free"); ok("E9")
    bo.install("7-acme.gift-1.0.0.zip"); bo.published(); bo.at("/discounts/costs"); expect(row("wrapping")).to_contain_text("Gift wrapping"); ok("E10")
    sel = p.get_by_label("Gift wrapping counts as"); sel.select_option("delivery"); expect(row("wrapping").locator("select")).to_have_value("delivery")
    shop.checkout(); shop.pick("Standard"); shop.p.get_by_text("Night blue").click(); expect(shop.p.get_by_role("button", name="Wrap it for free")).to_be_visible(); ok("E11"); sel.select_option(""); expect(row("wrapping").locator("select")).to_have_value(""); ok("E12")

# -------------------------------------------------------------------------------------------------------------- step 7
def step7(browser):
    bo, shop = Back(browser), Shop(browser); p = bo.p; card = lambda i: p.locator(f"[data-theme='{i}']"); NORD = "acme.nord"
    look = lambda page=None: (page or shop.p).locator(".nord")
    bo.choose("10-acme.nord-1.0.0.zip"); expect(p.locator(".review")).to_contain_text("Theme"); expect(p.locator(".review")).to_contain_text("Decide how every page of your shop looks"); expect(p.locator(".risks")).to_contain_text("runs in your customers' browsers"); ok("A1")
    bo.install("10-acme.nord-1.0.0.zip"); bo.at(f"/addons/{NORD}"); expect(p.locator(".page-h .pill")).to_have_text("Installed"); expect(bo.main).to_contain_text("Not in use"); ok("A2"); shop.p.goto(API); expect(look()).to_have_count(0); ok("A3")
    bo.at("/pages"); p.get_by_role("link", name="Themes").click(); expect(card("none")).to_contain_text("In use"); expect(card(NORD)).to_contain_text("product page, category pages"); ok("B1")
    with p.context.expect_page() as tab: card(NORD).get_by_role("button", name="Look at it").click()
    t = watch(tab.value); t.wait_for_url(f"{API}/", timeout=60_000); expect(look(t)).to_be_visible(); expect(t.locator(".os-preview")).to_contain_text("Preview of Nord. Only you see it like this"); t.screenshot(path=f"{SHOTS}/7-preview.png"); ok("B2")
    t.get_by_role("link", name="Mugs & cups").first.click(); expect(t.locator("h1")).to_have_text("Mugs & cups"); t.locator(".os-pc", has_text="Linen Mug").click(); expect(t.locator(".nord-buy")).to_contain_text("€19.20"); t.get_by_role("button", name="Put it in the cart").click(); expect(t.locator(".os-added")).to_contain_text("Added"); t.get_by_role("link", name="View cart").click(); expect(look(t)).to_be_visible(); expect(t.locator("#os-live")).to_contain_text("Linen Mug")
    t.goto(f"{API}/nope"); expect(look(t)).to_be_visible(); expect(t.locator("h1")).to_have_text("Page not found"); ok("B3")
    shop.p.goto(API); expect(look()).to_have_count(0); ok("B4"); t.get_by_role("link", name="End the preview").click(); t.wait_for_url(f"{API}/"); expect(look(t)).to_have_count(0); t.close(); ok("B5")

    card(NORD).get_by_role("button", name="Use it").click(); expect(p.locator(".ok-msg")).to_have_text("Your shop uses Nord now.", timeout=60_000); shop.p.reload(); expect(look()).to_be_visible(); green = lambda: shop.p.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--primary').trim()"); assert green() == "#1F4D3A", green(); p.screenshot(path=f"{SHOTS}/7-themes.png"); ok("C1")
    bo.at("/pages"); pc = lambda n: p.locator(".pcard", has_text=n).first
    for n in ["Header", "Footer", "Product page", "Category page"]: expect(pc(n)).to_contain_text("Drawn by Nord")
    expect(pc("Search results")).not_to_contain_text("Drawn by"); ok("C2")
    pc("Product page").get_by_role("link", name="Edit design").click(); expect(p.locator(".newfeat").first).to_contain_text("Your theme Nord draws this itself"); ok("C3")
    shop.p.goto(f"{API}/search?q=mug"); expect(look()).to_be_visible(); expect(shop.p.locator("h1")).to_contain_text("Results for “mug”"); ok("C4")
    bo.at("/themes"); card(NORD).get_by_role("link", name="Settings").click(); p.locator("[name=menu]").select_option(label="At the top"); p.locator("[name=claim]").fill("From Lisbon"); bo.button("Save settings").click(); expect(bo.main).to_contain_text("Settings saved"); bo.published(); shop.p.goto(API); expect(shop.p.locator(".nord--top")).to_contain_text("From Lisbon"); shop.p.screenshot(path=f"{SHOTS}/7-top.png"); ok("C5")
    bo.at("/themes"); bo.button("Go back to it").click(); expect(p.locator(".ok-msg")).to_contain_text("OpenShop's own look", timeout=60_000); shop.p.reload(); expect(look()).to_have_count(0); own = green(); assert own != "#1F4D3A", own; ok("C6")
    card(NORD).locator("input[type=checkbox]").uncheck(); card(NORD).get_by_role("button", name="Use it").click(); expect(p.locator(".ok-msg")).to_have_text("Your shop uses Nord now.", timeout=60_000); shop.p.reload(); expect(look()).to_be_visible(); assert green() == own, green(); ok("C7")

    bo.install("11-acme.nord-1.1.0-broken.zip", "The shop's pages can't be made with Nord. Nothing was changed."); expect(p.locator(".alert").first).to_contain_text("Layout.astro"); p.screenshot(path=f"{SHOTS}/7-refused.png"); shop.p.reload(); expect(look()).to_be_visible(); bo.at(f"/addons/{NORD}"); expect(p.locator(".page-h")).to_contain_text("1.0.0"); ok("D1")
    bo.at("/themes"); card("none").get_by_role("button", name="Use it").click(); expect(p.locator(".ok-msg")).to_contain_text("OpenShop's own look", timeout=60_000); bo.install("11-acme.nord-1.1.0-broken.zip"); ok("D2")
    bo.at("/themes")
    for b in ["Look at it", "Use it"]: card(NORD).get_by_role("button", name=b).click(); expect(p.locator(".alert").first).to_contain_text("can't be made with Nord", timeout=60_000); expect(p.locator(".alert").first).to_contain_text("Layout.astro"); expect(card(NORD).get_by_role("button", name=b)).to_be_enabled()
    shop.p.reload(); expect(look()).to_have_count(0); ok("D3"); bo.choose("10-acme.nord-1.0.0.zip"); expect(p.locator(".risks")).to_contain_text("Go back from version 1.1.0 to 1.0.0"); bo.install("10-acme.nord-1.0.0.zip"); bo.at("/themes"); card(NORD).get_by_role("button", name="Use it").click(); expect(p.locator(".ok-msg")).to_have_text("Your shop uses Nord now.", timeout=60_000); ok("D4")

    bo.install("12-acme.extras-1.0.0.zip"); bo.at("/addons/acme.extras"); expect(bo.main).to_contain_text("On product pages, under “Add to cart”"); expect(bo.main).to_contain_text("In the cart, under the total"); p.screenshot(path=f"{SHOTS}/7-extras.png", full_page=True); ok("E1"); assert bo.published()["state"] == "published"
    shop.put("Ramen Bowl"); stars = shop.p.get_by_role("group", name="Rate this product"); expect(shop.p.get_by_text("Be the first to rate it")).to_be_visible(); stars.get_by_role("button", name="4 stars").click(); mine = shop.p.get_by_text("4 of 5 from 1 visitor, 4 from you"); expect(mine).to_be_visible(); shop.p.reload(); expect(mine).to_be_visible(); shop.p.screenshot(path=f"{SHOTS}/7-stars.png"); ok("E2")
    shop.cart(); expect(shop.sum).to_contain_text(re.compile("leaves (today|tomorrow)")); ok("E3")
    bo.at("/pages"); bo.button("+ New page").click(); p.locator(".tcard", has_text="Blank").click(); p.locator("input[name=title]").fill("Opening"); p.locator("input[name=slug]").fill("opening"); bo.button("Create and open builder").click(); p.locator(".tile", has_text="Notice").click(); canvas = p.frame_locator("iframe[title='Page canvas']"); expect(canvas.locator(".os-note")).to_contain_text("Notice: see it in the shop"); p.screenshot(path=f"{SHOTS}/7-builder.png"); ok("E4")
    publish = p.locator("button.publish"); publish.click(); expect(p.locator(".status")).to_contain_text("Notice: Text is required."); ok("E5")
    p.locator("os-inspector [name=text]").fill("Closed on Monday"); p.locator("os-inspector [name=tone]").select_option(label="Warm"); publish.click(); expect(p.locator(".status")).to_have_text("Published", timeout=30_000); url = p.url; page = f"{API}/s/opening"; shop.p.goto(page); expect(shop.p.locator(".notice.warm")).to_have_text("Closed on Monday"); ok("E6")
    bo.at("/addons/acme.extras"); p.locator("label.sw", has_text="Star rating").click(); p.wait_for_timeout(500); bo.published(); shop.put("Ramen Bowl"); expect(stars).to_have_count(0); shop.cart(); expect(shop.sum).to_contain_text("Order"); expect(shop.sum).to_contain_text(re.compile("leaves (today|tomorrow)")); ok("E7")
    bo.button("Turn off").click(); expect(p.locator(".page-h .pill")).to_have_text("Off"); bo.published(); shop.p.goto(page); expect(shop.p.locator(".nord")).to_be_visible(); expect(shop.p.locator(".notice")).to_have_count(0); p.goto(url); canvas.locator(".os-note").click(); expect(canvas.locator(".os-note")).to_contain_text("the addon this came from is off or was removed"); expect(p.locator("os-inspector")).to_contain_text("The addon this came from is off or was removed"); ok("E8")
    bo.at("/addons/acme.extras"); bo.button("Turn on").click(); expect(p.locator(".page-h .pill")).to_have_text("On"); bo.published(); shop.p.goto(page); expect(shop.p.locator(".notice")).to_have_text("Closed on Monday"); ok("E9")
    p.goto(url); p.locator(".tile", has_text="Large quote").click(); p.locator("os-inspector [name=text]").fill("It holds my coffee and my mood."); publish.click(); expect(p.locator(".status")).to_have_text("Published", timeout=30_000); shop.p.goto(page); expect(shop.p.locator(".quote blockquote")).to_have_text("It holds my coffee and my mood."); shop.p.screenshot(path=f"{SHOTS}/7-quote.png"); ok("E10")
    bo.at(f"/addons/{NORD}"); bo.remove(); bo.published(); shop.p.goto(API); expect(look()).to_have_count(0); assert green() == "#1F4D3A"; ok("F1")
    bo.at("/themes"); bo.button("Go back to it").click(); expect(p.locator(".ok-msg")).to_contain_text("OpenShop's own look", timeout=60_000); shop.p.reload(); assert green() == own, green(); ok("F2")
    dana = Back(browser, ("dana@maison-dune.test", "dune-staff-2026")); expect(dana.p.get_by_role("link", name="Addons")).to_have_count(0); dana.at("/themes"); expect(dana.p.get_by_role("link", name="+ Install")).to_have_count(0); expect(dana.main).to_contain_text("OpenShop's own look"); ok("Dana")

# -------------------------------------------------------------------------------------------------------------- step 8
def step8(browser):
    bo, shop = Back(browser), Shop(browser); p = bo.p; f = bo.frame(); say = f.locator("#done")
    bo.choose("13-openshop.delivery-1.1.0.zip"); expect(p.locator(".risks input")).to_have_count(3); bo.install("13-openshop.delivery-1.1.0.zip"); bo.at("/addons/openshop.delivery"); expect(p.locator(".page-h .pill")).to_have_text("On"); expect(p.get_by_role("link", name="Shipments")).to_be_visible(); ok("A1")
    early = Shop(browser); early.put("Trinket Dish"); early.checkout("early@example.com"); expect(early.p.locator("[data-os-step]")).to_have_count(3); early.place("€16.00"); ok("A2"); bo.published()
    p.get_by_role("link", name="Delivery prices").click(); expect(f.locator("#off")).to_be_visible(); f.get_by_label("Standard delivery there").fill("4.90"); f.get_by_label("Express delivery there").fill("9.90"); f.get_by_label("To every other country").fill("14.90"); f.get_by_role("button", name="Fill in").click(); zone = lambda n: f.locator(f".zone[data-zone='{n}']"); way = lambda z, w: zone(z).locator(f".way[data-way='{w}']"); expect(zone("Portugal")).to_be_visible(); expect(zone("Everywhere else")).to_be_visible(); ok("A3")
    w = way("Portugal", "Standard"); w.get_by_label("Up to").fill("2"); w.get_by_role("button", name="+ Another price").click(); expect(w.get_by_label("Price", exact=True)).to_have_count(2); w.get_by_label("Price", exact=True).nth(1).fill("8.90"); ok("A4"); way("Portugal", "Express").get_by_label("Up to").fill("5"); ok("A5")
    f.get_by_role("button", name="+ Add a zone").click(); z = f.locator(".zone").last; z.locator("input").nth(0).fill("Islands"); z.locator("input").nth(1).fill("9*"); z.locator("select").select_option("PT"); z = zone("Islands"); i = way("Islands", "Standard"); i.get_by_role("button", name="+ Price").click(); i.get_by_label("Price", exact=True).fill("12.50"); i.locator(".days input").fill("7 to 10 days"); ok("A6")
    f.locator(".ways").first.locator("input").nth(2).fill("https://carrier.example/track/{number}"); ok("A7"); f.get_by_role("button", name="+ Add a place").click(); pl = f.locator(".places input"); pl.nth(0).fill("Studio"); pl.nth(1).fill("Rua das Flores 12, Lisbon"); pl.nth(2).fill("Mon to Fri 10–18"); f.get_by_label("Your address, for labels").fill("Maison Dune\nRua das Flores 12\n1200-192 Lisbon\nPortugal"); f.get_by_role("button", name="Save").click(); expect(say).to_have_text("Saved. The checkout uses it now."); p.screenshot(path=f"{SHOTS}/8-prices.png", full_page=True); ok("A8")
    def trial(expected, **v):
        box = f.locator("section.card", has_text="Try it out")
        for k, x in v.items():
            if k == "country": box.locator("select").select_option(x)
            else: box.locator("input").nth({"postcode": 0, "kg": 1}[k]).fill(x)
        f.get_by_role("button", name="Show").click(); expect(f.locator("#trial td:nth-child(2)")).to_have_text([*expected, "Free"])
    f.locator("#trial").scroll_into_view_if_needed(); trial(["4.90", "9.90"], country="PT", postcode="1200-001", kg="1"); trial(["8.90", "9.90"], kg="3"); trial(["8.90"], kg="6"); trial(["12.50"], postcode="9500-321"); trial(["14.90"], country="BR"); ok("A9")
    i.get_by_label("Remove this price").click(); f.get_by_role("button", name="Save").click(); expect(f.locator("#error")).to_contain_text("Islands has no prices. Enter one, or remove the zone"); bo.at("/addon-screens/openshop.delivery/setup"); expect(way("Islands", "Standard").get_by_label("Price", exact=True)).to_have_value("12.50"); ok("A edge")

    product = bo.product; product("Stoneware Bowl", weight="900"); ok("B1"); product("Serving Platter", weight="2500", surcharge="3"); ok("B2"); product("Moon Vase", pickupOnly="Yes"); ok("B3")
    bo.at("/products")
    p.locator("summary", has_text="Export").click()
    with p.expect_download() as d: p.get_by_role("button", name="Spreadsheet (CSV)", exact=True).click()
    head = open(d.value.path(), encoding="utf-8-sig").readline(); assert "openshop.delivery" in head and "weight" in head, head; ok("B4")

    shop.p.goto(f"{API}/search?q=Stoneware+Bowl"); shop.p.locator(".os-pc", has_text="Stoneware Bowl").first.click(); est = shop.p.locator(".delivery"); expect(est).to_contain_text("Delivery to Portugal"); expect(est).to_contain_text("€4.90"); expect(est).to_contain_text("€9.90"); expect(est).to_contain_text("Or pick it up: Studio"); shop.p.screenshot(path=f"{SHOTS}/8-product.png"); ok("C1")
    shop.p.goto(f"{API}/search?q=Moon+Vase"); shop.p.locator(".os-pc", has_text="Moon Vase").first.click(); expect(shop.p.locator(".delivery")).to_contain_text("Only to pick up"); ok("C2")
    lisbon = dict(line="Rua do Sol 3", postcode="1200-001", city="Lisbon"); cost = lambda t, x: expect(shop.card(t)).to_contain_text(x); none = lambda t: expect(shop.card(t)).to_have_count(0); P = "Pick up: Studio"
    shop.put("Stoneware Bowl", 2); shop.checkout(**lisbon); cost("Standard", "€4.90"); cost("Express", "€9.90"); cost(P, "Free"); shop.p.screenshot(path=f"{SHOTS}/8-checkout.png"); ok("C3")
    shop.change("address"); shop.address(line="Rua do Mar 1", postcode="9500-321", city="Ponta Delgada"); cost("Standard", "€12.50"); cost("Standard", "7 to 10 days"); none("Express"); cost(P, "Free"); ok("C4")
    shop.change("address"); shop.address("BR", "Rua A 1", "01000-000", "São Paulo"); cost("Standard", "€14.90"); cost("Standard", "5 to 10 days"); none("Express"); ok("C5")
    shop.change("address"); shop.address(**lisbon); shop.put("Serving Platter"); shop.checkout(); cost("Standard", "€11.90"); cost("Express", "€12.90"); ok("C6")
    shop.put("Moon Vase"); shop.checkout(); none("Standard"); cost(P, "Free"); expect(shop.live).to_contain_text("Moon Vase can't be sent"); ok("C7")
    shop.cart(); [shop.p.locator("[data-os-line]", has_text=n).get_by_role("button", name="Remove").click() or shop.p.wait_for_timeout(500) for n in ["Serving Platter", "Moon Vase"]]; shop.checkout(); shop.p.get_by_label("Note for the driver").fill("Ring twice"); shop.pick("Standard"); shop.place("€80.90"); expect(shop.live).to_contain_text("We are packing your order."); shop.p.screenshot(path=f"{SHOTS}/8-order.png"); ok("C8")
    vase = Shop(browser); vase.put("Moon Vase"); vase.checkout("vase@example.com"); vase.pick(P); vase.place("€57.80"); expect(vase.live).to_contain_text("Rua das Flores 12, Lisbon"); ok("C9"); spain = Shop(browser); spain.put("Linen Mug"); spain.checkout("es@example.com", country="ES", line="Calle 1", postcode="28001", city="Madrid"); expect(spain.card("Standard")).to_contain_text("€14.90"); spain.pick("Standard"); spain.place("€34.10"); ok("C10")

    p.get_by_role("link", name="Shipments").click(); rows = f.locator("tr[data-order]"); expect(rows).to_have_count(4); expect(f.locator("#tabs")).to_contain_text("To send 4"); bowls = f.locator("tr[data-order]", has_text="Stoneware Bowl"); expect(bowls).to_contain_text("1.80 kg"); expect(bowls).to_contain_text("Ring twice"); p.screenshot(path=f"{SHOTS}/8-shipments.png"); ok("D1")
    inner = [x for x in p.frames if "/api/addon-ui/" in x.url][-1]; inner.evaluate("() => { window.print = () => { window.printed = (window.printed ?? 0) + 1; }; }")
    def paper(name):
        """What the printer would get: #paper with the addon's own print styles."""
        css = open(os.path.join(ROOT, "official/openshop.delivery/ui/delivery.css")).read() if os.path.exists(os.path.join(ROOT, "official")) else ""
        x = browser.new_page(viewport={"width": 560, "height": 800}); x.set_content(f"<style>{css}</style><body><p>not on paper</p>{inner.evaluate('document.getElementById(`paper`).outerHTML')}"); x.emulate_media(media="print"); x.screenshot(path=f"{SHOTS}/{name}.png", full_page=True); text = x.inner_text("body"); x.close(); return text
    bowls.locator("input[type=checkbox]").check(); f.locator("tr[data-order]", has_text="Moon Vase").locator("input[type=checkbox]").check(); f.get_by_role("button", name="Print packing lists").click(); assert inner.evaluate("window.printed") == 1; text = paper("8-packing"); assert text.count("Packing list, order") == 2 and "not on paper" not in text, text; ok("D2")
    f.get_by_role("button", name="Print labels").click(); assert inner.evaluate("window.printed") == 2; text = paper("8-label"); assert "Ann Silva" in text and "Maison Dune" in text and "Moon Vase" not in text and "Pick up" not in text, text; ok("D3")
    with p.expect_download() as d: f.get_by_role("button", name="Download for your carrier").click()
    csv = open(d.value.path(), encoding="utf-8-sig").read(); assert csv.count("\n") == 3 and '"1200-001"' in csv and '"1.80"' in csv, csv; ok("D4")
    bowls.get_by_role("textbox").fill("CT123456789PT"); bowls.get_by_role("button", name="Sent").click(); expect(rows).to_have_count(3); f.get_by_role("button", name="Sent 1").click(); expect(rows).to_contain_text(["CT123456789PT"]); ok("D5")
    track = shop.p.locator(".track"); shop.p.reload(); expect(track).to_contain_text("Sent on"); expect(track.get_by_role("link")).to_have_attribute("href", "https://carrier.example/track/CT123456789PT"); ok("D6")
    bowls.locator("button").first.click(); expect(p).to_have_url(re.compile("/orders/")); expect(p.locator("h1").first).to_be_visible(); expect(bo.main).to_contain_text("CT123456789PT"); expect(p.locator("select").first).to_have_value("shipped"); p.screenshot(path=f"{SHOTS}/8-panel.png", full_page=True); ok("D7")
    f.get_by_label("Tracking number").fill("CT123456780PT"); f.get_by_role("button", name="Save the number").click(); expect(bo.main).to_contain_text("CT123456780PT"); shop.p.reload(); expect(track).to_contain_text("CT123456780PT"); ok("D8")
    p.get_by_role("link", name="Shipments").click(); f.locator("tr[data-order]", has_text="Moon Vase").get_by_role("button", name="Collected").click(); expect(f.locator("#tabs")).to_contain_text("Collected 1"); vase.p.reload(); expect(vase.live).to_contain_text("Picked up on"); ok("D9")
    es = f.locator("tr[data-order]", has_text="Linen Mug"); es.locator("button").first.click(); expect(p).to_have_url(re.compile("/orders/")); p.locator("select").first.select_option("cancelled"); p.wait_for_timeout(1500); p.get_by_role("link", name="Shipments").click(); expect(f.locator("#tabs")).to_contain_text("Cancelled 1"); expect(es).to_have_count(0); ok("D10")
    f.get_by_role("button", name="Sent 1").click(); bowls.get_by_role("button", name="Undo").click(); expect(f.locator("#tabs")).to_contain_text("To send 2"); ok("D11")

    bo.at("/discounts/costs"); [expect(p.locator(f"tr[data-cost='delivery.{o}']")).to_be_visible() for o in ["standard", "express", "pickup"]]; ok("E1")
    p.get_by_role("link", name="+ New offer").click(); box = lambda t: p.locator(".costs label", has_text=t).locator("input"); box("Delivery").uncheck(); box("Standard").check(); p.locator("input[name=name]").fill("Free from 75"); p.locator("input[name=label]").fill("Free delivery from €75"); p.locator("input[name=minSub]").fill("75"); bo.button("Create offer").click(); expect(p.locator(".page-h")).to_contain_text("Running")
    n = Shop(browser); n.put("Stoneware Bowl", 2); n.checkout("n@example.com", **lisbon); expect(n.card("Standard")).to_contain_text("Free"); expect(n.card("Express")).to_contain_text("€9.90"); n.pick("Express"); ok("E2")
    pat = Back(browser, ("pat@maison-dune.test", "dune-staff-2026")); expect(pat.p.get_by_role("link", name="Shipments")).to_be_visible(); expect(pat.p.get_by_role("link", name="Delivery prices")).to_have_count(0); pat.p.get_by_role("link", name="Shipments").click(); expect(pat.frame().locator("tr[data-order]").first).to_be_visible(); ok("E3")
    p.get_by_role("link", name="Delivery prices").click(); f.locator(".ways").nth(1).get_by_role("button", name="Remove").click(); f.get_by_role("button", name="Save").click(); expect(say).to_contain_text("Saved"); n.p.reload(); expect(n.live).to_contain_text("Something changed. Please check this again."); expect(n.card("Express")).to_have_count(0); ok("E4")
    bo.at("/addons/openshop.delivery"); bo.button("Turn off").click(); expect(p.locator(".page-h .pill")).to_have_text("Off"); bo.published(); n.p.reload(); expect(n.p.locator("[data-os-step]")).to_have_count(3); shop.put("Stoneware Bowl"); expect(shop.p.locator(".delivery")).to_have_count(0); ok("F1")
    bo.button("Turn on").click(); expect(p.locator(".page-h .pill")).to_have_text("On"); bo.published(); n.p.reload(); expect(n.card("Standard")).to_contain_text("Free"); ok("F2")

# ------------------------------------------------------------------------------------------------------------- step 9a
def step9a(browser):
    bo, zip = Back(browser), "13-openshop.delivery-1.1.0.zip"; p, f = bo.p, bo.frame(); menu = lambda t: p.locator(".side").get_by_role("link", name=t, exact=True)
    bo.choose(zip); expect(p.locator(".caps")).to_contain_text("Add columns, filters and buttons to your lists of orders, products and customers"); ok("A1")
    bo.install(zip); [expect(menu(t)).to_be_visible() for t in ["Start", "Shipments", "Delivery prices"]]; expect(p.locator(".side nav a").first).to_have_text("Start"); ok("A2")
    menu("Start").click(); expect(f.locator("#say")).to_have_text("Nothing to send. Well done!"); ok("A3"); bo.published()
    menu("Delivery prices").click(); f.get_by_label("Standard delivery there").fill("4.90"); f.get_by_label("Express delivery there").fill("9.90"); f.get_by_label("To every other country").fill("14.90"); f.get_by_role("button", name="Fill in").click(); f.get_by_role("button", name="+ Add a place").click(); f.locator(".places input").nth(0).fill("Studio"); f.locator(".places input").nth(1).fill("Rua das Flores 12, Lisbon"); f.get_by_role("button", name="Save").click(); expect(f.locator("#done")).to_have_text("Saved. The checkout uses it now."); ok("A4")
    for what, way in [("Stoneware Bowl", "Standard"), ("Linen Mug", "Standard"), ("Linen Mug", "Pick up: Studio")]: s = Shop(browser); s.put(what); s.checkout(f"{what.split()[0].lower()}@example.com"); s.pick(way); s.p.get_by_role("button", name=re.compile("^Place order for")).click(); expect(s.p.locator("h1")).to_contain_text("Thank you"); s.ctx.close()
    ok("A5"); p.wait_for_timeout(1500)

    rows, col, pick = p.locator("tbody tr"), lambda name: [p.locator("thead th").all_inner_texts().index(name), p.locator("tbody tr").count()], lambda v: p.get_by_label("Delivery", exact=True).select_option(label=f"Delivery: {v}")
    def cells(name): i = [t.strip() for t in p.locator("thead th").all_inner_texts()].index(name); return [r.locator("td").nth(i).inner_text().strip() for r in rows.all()]
    menu("Orders").click(); expect(rows.first).to_be_visible(); got = cells("Delivery"); assert got[:3] == ["To pick up", "To send", "To send"] and set(got[3:]) == {"—"}, got; assert set(cells("Tracking number")) == {"—"}; expect(p.locator("tbody input[type=checkbox]")).to_have_count(len(got)); p.screenshot(path=f"{SHOTS}/9a-orders.png"); ok("B1")
    pick("To send"); expect(rows).to_have_count(2); ok("B2"); every = p.get_by_label("Select all orders shown"); bar = p.locator(".bulkbar")
    every.check(); expect(bar).to_contain_text("2 selected"); p.screenshot(path=f"{SHOTS}/9a-selected.png"); ok("B3")
    bar.get_by_role("button", name="Print labels").click(); expect(f.locator("#only")).to_contain_text("The 2 orders you selected."); boxes = f.locator("tr[data-order] input[type=checkbox]"); expect(boxes).to_have_count(2); [expect(b).to_be_checked() for b in boxes.all()]; inner = [x for x in p.frames if "/api/addon-ui/" in x.url][-1]; inner.evaluate("() => { window.print = () => { window.printed = 1; }; }"); f.get_by_role("button", name="Print labels").click(); assert inner.evaluate("window.printed") == 1; p.screenshot(path=f"{SHOTS}/9a-labels.png"); ok("B4")
    p.reload(); expect(boxes).to_have_count(2); f.get_by_role("button", name="Show all shipments").click(); expect(f.locator("#tabs")).to_contain_text("To send 3"); expect(boxes).to_have_count(3); ok("B5")
    menu("Orders").click(); pick("To send"); every.check(); bar.get_by_role("button", name="Mark as sent").click(); expect(p.locator(".ok-msg")).to_have_text("2 orders are marked as sent."); expect(p.locator(".empty-state")).to_contain_text("No orders match"); ok("B6")
    bo.button("Show all orders").click(); expect(rows.nth(2)).to_be_visible(); assert cells("Delivery")[:3] == ["To pick up", "Sent", "Sent"], cells("Delivery"); assert [rows.nth(i).locator("select").input_value() for i in (1, 2)] == ["shipped"] * 2; ok("B7")
    for i in (0, 1): rows.nth(i).locator("input[type=checkbox]").check()
    bar.get_by_role("button", name="Mark as sent").click(); expect(p.locator(".ok-msg")).to_have_text("Nothing was changed. 1 is picked up by the customer. 1 was sent, collected or cancelled already."); ok("B8")
    pick("not set"); expect(rows.first).to_be_visible(); paid = rows.filter(has=p.locator("select.paid")).first; name = paid.locator("a").first.get_attribute("href"); paid.locator("input[type=checkbox]").check(); bar.get_by_role("button", name="Mark as sent").click(); expect(p.locator(".ok-msg")).to_have_text("1 order is marked as sent."); expect(p.locator(f"a[href='{name}']")).to_have_count(0); ok("B9")
    every.check(); n = rows.count(); expect(bar).to_contain_text(f"{n} selected"); pick("To pick up"); expect(rows).to_have_count(1); expect(bar).to_have_count(0); pick("any"); expect(bar).to_contain_text(f"{n} selected"); ok("edge: filter after selecting")
    pick("To pick up"); rows.first.locator("a").first.click(); expect(p).to_have_url(re.compile("/orders/")); [expect(p.locator(".page-h").get_by_role("button", name=t)).to_be_visible() for t in ["Print labels", "Mark as sent"]]; p.screenshot(path=f"{SHOTS}/9a-order.png"); ok("B10")

    bo.product("Stoneware Bowl", weight="900"); bo.product("Moon Vase", pickupOnly="Yes"); bo.at("/products"); p.wait_for_timeout(600); w = cells("Weight (g)"); assert w.count("900") == 1 and "—" in w, w; ok("C1")
    p.locator(".addon-filters select").select_option(label="Can't be sent, only picked up: Yes"); expect(rows).to_have_count(1); expect(rows).to_contain_text(["Moon Vase"]); p.wait_for_timeout(300); p.reload(); expect(rows).to_have_count(1); expect(p.locator(".addon-filters select")).to_have_value("yes"); p.screenshot(path=f"{SHOTS}/9a-products.png"); ok("C2")

    menu("Start").click(); expect(f.locator("#say")).to_contain_text("1 to pick up"); expect(f.locator("#rows tr")).to_have_count(1); p.screenshot(path=f"{SHOTS}/9a-start.png"); ok("D1")
    f.locator("#rows button").first.click(); expect(p).to_have_url(re.compile("/orders/")); p.go_back(); f.get_by_role("button", name="All shipments").click(); expect(p).to_have_url(re.compile("/addon-screens/openshop.delivery/shipments")); ok("D2")
    bo.button("Sign out").click(); p.locator("input[type=email]").fill(OWNER[0]); p.locator("input[type=password]").fill(OWNER[1]); p.keyboard.press("Enter"); p.wait_for_url(re.compile("/start$")); ok("D3")
    pat = Back(browser, ("pat@maison-dune.test", "dune-staff-2026")); pat.p.wait_for_url(re.compile("/start$")); pat.at("/orders"); pat.p.get_by_label("Select all orders shown").check(); [expect(pat.p.locator(".bulkbar").get_by_role("button", name=t)).to_be_visible() for t in ["Print labels", "Mark as sent"]]; ok("E1")
    vera = Back(browser, ("vera@maison-dune.test", "dune-staff-2026")); vera.at("/orders"); expect(vera.p.get_by_label("Delivery", exact=True)).to_be_visible(); expect(vera.p.locator("thead")).to_contain_text("Tracking number"); expect(vera.p.locator("tbody input")).to_have_count(0); expect(vera.p.get_by_role("link", name="Start", exact=True)).to_have_count(0); ok("E2")

    bo.at("/addons/openshop.delivery"); places = p.locator("section", has=p.get_by_role("heading", name="In the backoffice")); expect(places.locator("input")).to_have_count(9); p.screenshot(path=f"{SHOTS}/9a-places.png", full_page=True); ok("F1"); off = ["column/order/tracking", "button/send-orders", "card/todo"]
    def switch(on):
        for k in off: places.locator("label", has=p.locator(f"input[name='{k}']")).click(); expect(places.locator(f"input[name='{k}']")).to_be_checked(checked=on); p.wait_for_timeout(400)
    switch(False); expect(menu("Start")).to_have_count(0); menu("Orders").click(); expect(rows.first).to_be_visible(); assert "Tracking number" not in p.locator("thead").inner_text(); rows.first.locator("input[type=checkbox]").check(); expect(bar.get_by_role("button", name="Print labels")).to_be_visible(); expect(bar.get_by_role("button", name="Mark as sent")).to_have_count(0); ok("F2")
    bo.at("/addons/openshop.delivery"); switch(True); expect(menu("Start")).to_be_visible(); ok("F3")
    bo.button("Turn off").click(); expect(p.locator(".page-h .pill")).to_have_text("Off"); bo.at("/orders"); expect(p.locator("tbody input")).to_have_count(0); expect(p.locator(".addon").first).to_contain_text("Delivery: Delivery"); bo.at("/addons/openshop.delivery"); bo.button("Turn on").click(); expect(p.locator(".page-h .pill")).to_have_text("On"); ok("F4")

# ------------------------------------------------------------------------------------------------------------- step 9b
# PG_URL (with the password "demo"), MONGO_URL: empty databases. FILE: the name of the SQLite file it starts with. RESTART, CRASH, FILL, PG_OFF, PG_ON:
# commands that do what the demo's run.sh does with the same names.
def step9b(browser):
    run = lambda name: subprocess.run(os.environ[name], shell=True, check=True, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=300)
    PG, MONGO = os.environ.get("PG_URL", "postgres://shop:demo@localhost:5433/e2e"), os.environ.get("MONGO_URL", "mongodb://localhost:27117/"); mongo_db, first = os.environ.get("MONGO_DB", "openshop"), os.environ.get("FILE", "shop.db")
    bo = Back(browser); p = bo.p; card = lambda n: p.locator(f"section[aria-label='{n}']"); now, moving = p.locator(".in-use"), p.locator("section[aria-label='Move']")
    def use(n): card(n).get_by_role("button", name=re.compile("^Use ")).click()
    def attempt(n): card(n).get_by_role("button", name="Try it out").click(); expect(card(n).get_by_role("button", name=re.compile("Trying"))).to_have_count(0, timeout=60_000)
    def move(n): card(n).get_by_role("button", name="Move my shop to it").click(); expect(p.locator("form")).to_have_count(0, timeout=60_000)
    def done(n): expect(p.locator(".ok-msg")).to_contain_text(f"to {n} on", timeout=180_000); expect(now).to_contain_text(n)
    bo.at("/addons"); p.get_by_role("link", name="Database", exact=True).click(); expect(now).to_contain_text("SQLite"); expect(now).to_contain_text(first); expect(now).to_contain_text("Chosen by whoever started this server."); expect(p.locator("section .sec-row button")).to_have_count(3); p.screenshot(path=f"{SHOTS}/9b-database.png", full_page=True); ok("A1")

    url, schema = p.locator("input[name=url]"), p.locator("input[name=schema]"); use("PostgreSQL"); attempt("PostgreSQL"); expect(card("PostgreSQL").locator(".ferr")).to_have_text("is required"); ok("B1")
    url.fill(PG.replace(":demo@", ":wrong@")); attempt("PostgreSQL"); expect(card("PostgreSQL").locator(".alert")).to_contain_text('It can\'t be opened: password authentication failed for user "shop"'); ok("B2")
    found = card("PostgreSQL").locator(".found"); url.fill(PG); attempt("PostgreSQL"); expect(found).to_contain_text("It works: PostgreSQL 16"); expect(found).to_contain_text("It is empty, ready for your shop."); p.screenshot(path=f"{SHOTS}/9b-found.png", full_page=True); ok("B3")
    schema.fill("maison"); expect(found).to_have_count(0); attempt("PostgreSQL"); expect(found).to_be_visible(); ok("B4"); move("PostgreSQL"); done("PostgreSQL"); expect(p.locator(".ok-msg")).to_contain_text("from SQLite"); p.screenshot(path=f"{SHOTS}/9b-done.png", full_page=True); ok("B5")
    for path, text in [("/products", "Linen Mug"), ("/orders", "Jonas Weber"), ("/discounts", "Winter sale"), ("/pages", "Front page")]: bo.at(path); expect(bo.main).to_contain_text(text)
    ok("B6"); shop = Shop(browser); shop.put("Linen Mug"); shop.checkout("first@example.com"); shop.p.get_by_role("button", name=re.compile("^Place order for")).click(); expect(shop.p.locator("h1")).to_contain_text("Thank you"); bo.at("/orders"); expect(bo.main).to_contain_text("first@example.com"); bo.product("Bud Vase", price="31"); bo.at("/products?q=Bud%20Vase"); expect(p.locator("tbody tr").first).to_contain_text("€31.00"); ok("B7")
    run("RESTART"); bo.at("/database"); expect(now).to_contain_text("PostgreSQL"); expect(now).to_contain_text("Since"); ok("B8")

    run("FILL"); ok("C1"); buyer = Shop(browser); buyer.put("Stoneware Bowl"); buyer.checkout("during@example.com"); place = buyer.p.get_by_role("button", name=re.compile("^Place order for")); expect(place).to_be_visible(); other, looks = Shop(browser), Shop(browser); other.p.goto(f"{API}/search?q=Linen+Mug"); other.p.locator(".os-pc", has_text="Linen Mug").first.click(); expect(other.p.locator("h1").first).to_contain_text("Linen Mug"); ok("C2")
    bo.at("/database"); use("MongoDB"); url.fill(MONGO); p.locator("input[name=database]").fill(mongo_db); attempt("MongoDB"); move("MongoDB"); expect(moving).to_contain_text("Your shop goes on as usual"); expect(moving.locator(".steps li")).to_have_count(3); ok("C3")
    place.click(); expect(buyer.p.locator("h1")).to_contain_text("Thank you"); expect(moving.locator(".steps .on")).not_to_have_text("Switch over"); t = time.time(); looks.p.goto(f"{API}/search?q=linen"); expect(looks.p.locator(".os-pc").first).to_be_visible(); assert time.time() - t < 3; p.screenshot(path=f"{SHOTS}/9b-moving.png", full_page=True); ok("C4")
    expect(moving.locator(".steps .on")).to_have_text("Switch over", timeout=180_000); t = time.time(); other.p.locator("form[data-os-add] button").click(); expect(other.p.locator(".os-added")).to_contain_text("View cart", timeout=120_000); waited = time.time() - t; done("MongoDB"); print(f"    put in the cart after {waited:.1f} s"); other.cart(); expect(other.live).to_contain_text("Linen Mug"); ok("C5")
    bo.at("/orders"); expect(bo.main).to_contain_text("during@example.com"); ok("C6")

    bo.at("/database"); use("PostgreSQL"); again = lambda: (url.fill(PG), schema.fill("maison"), attempt("PostgreSQL")); again(); expect(found).to_contain_text("There is a shop in it: Maison Dune, with 25 products"); expect(found).to_contain_text("Your shop left it on"); expect(card("PostgreSQL").get_by_role("button", name="Move my shop to it")).to_be_disabled(); p.screenshot(path=f"{SHOTS}/9b-replace.png", full_page=True); ok("D1")
    card("PostgreSQL").locator("input[name=replace]").check(); move("PostgreSQL"); moving.get_by_role("button", name="Stop the move").click(); expect(p.locator(".note-box")).to_contain_text("The move to PostgreSQL was stopped. Your shop is still on MongoDB", timeout=30_000); expect(now).to_contain_text("MongoDB"); ok("D2")
    use("PostgreSQL"); again(); expect(found).to_contain_text("a copy in it that was never finished"); ok("D3")
    move("PostgreSQL"); p.wait_for_timeout(1500); run("PG_OFF"); expect(p.locator(".alert")).to_contain_text("The move to PostgreSQL failed:", timeout=60_000); print("   ", p.locator(".alert").inner_text()); expect(now).to_contain_text("MongoDB"); run("PG_ON"); ok("D4")
    use("PostgreSQL"); again(); move("PostgreSQL"); p.wait_for_timeout(1500); run("CRASH"); run("RESTART"); bo.at("/database"); expect(now).to_contain_text("MongoDB"); expect(p.locator(".alert")).to_contain_text("The server that was moving the shop stopped.", timeout=60_000); ok("D5")
    use("MongoDB"); url.fill(MONGO); p.locator("input[name=database]").fill(mongo_db); attempt("MongoDB"); expect(card("MongoDB").locator(".alert")).to_have_text("This is the database the shop is using now."); ok("D6")

    bo.at("/database"); file = p.locator("input[name=file]"); use("SQLite"); file.fill("second.db"); attempt("SQLite"); expect(card("SQLite").locator(".found")).to_contain_text("It is empty"); move("SQLite"); done("SQLite"); expect(now).to_contain_text("second.db"); ok("E1")
    use("SQLite"); file.fill(first); attempt("SQLite"); expect(card("SQLite").locator(".found")).to_contain_text("There is a shop in it: Maison Dune"); expect(card("SQLite").locator(".found")).to_contain_text("Your shop left it on"); ok("E2")
    bo.at("/activity"); log = bo.main; [expect(log).to_contain_text(t) for t in ["move database openshop.sqlite", "move-fail database openshop.postgres", "move-cancel database openshop.postgres"]]; ok("E3")
    dana = Back(browser, ("dana@maison-dune.test", "dune-staff-2026")); dana.p.goto(f"{BO}/database"); expect(dana.p.locator("h1")).to_contain_text("You don't have access"); ok("E4")
    problems[:] = [x for x in problems if not re.search(r"502 \(Bad Gateway|ERR_CONNECTION_REFUSED|@vite/client", x)]  # the servers were stopped on purpose

if __name__ == "__main__":
    steps = {"6": step6, "7": step7, "8": step8, "9a": step9a, "9b": step9b}
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        for a in sys.argv[1:] or ["6"]: steps[a](browser)
    print("\nproblems:", *problems, sep="\n  ") if problems else print("\nNo console errors.")
    sys.exit(1 if problems else 0)
