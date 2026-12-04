#!/usr/bin/env python3
"""Long-lived browser daemon for the Pokemon watcher.

One browser, one persistent profile, many warm pages. Node speaks
line-delimited JSON to this process on stdin and reads replies on stdout.
Logs go to stderr so stdout stays a clean protocol channel.

Request:

    {"id": "r1", "op": "observe", "watch": {...}}

Reply:

    {"id": "r1", "ok": true, "observation": {...}}

The daemon answers from a rate-limited cache when a watch was observed more
recently than its retailer allows. That lets Node tick fast without hammering
a retailer that answers with a bot challenge.
"""

import json
import math
import os
import re
import signal
import socket
import sys
import time
import traceback
from urllib.parse import quote, urljoin

# Run with -I, which keeps the script directory off sys.path, so the sibling
# pricing module needs an explicit entry. Both files are ours, not untrusted.
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from cloakbrowser import launch_persistent_context

from labels import page_availability
from pricing import NEW_CONDITION, first_party_offer, read_price, read_total

PROFILE = "/Users/rchoi/Developer/personal/pokemon-card-watcher/.state/profile"
ORDERS_DIR = "/Users/rchoi/Developer/personal/pokemon-card-watcher/.state/orders"

# Availability vocabulary. Ordered from most to least actionable.
IN_STOCK = "IN_STOCK"
IN_STORE_ONLY = "IN_STORE_ONLY"
QUEUED = "QUEUED"
OUT_OF_STOCK = "OUT_OF_STOCK"
UNAVAILABLE = "UNAVAILABLE"
CHALLENGE = "CHALLENGE"
UNKNOWN = "UNKNOWN"
ERROR = "ERROR"

# A challenged watch waits base * 2^n seconds between checks, capped here.
CHALLENGE_BACKOFF_MAX = 16

LD_JSON = re.compile(
    r'<script[^>]*type=["\']application/ld\+json["\'][^>]*>(.*?)</script>',
    re.DOTALL | re.IGNORECASE,
)
PC_OFFER_ID = re.compile(r"/product/status/([A-Za-z0-9_+/=-]+)")

BB_BUTTON_STATES = {
    "ADD_TO_CART": IN_STOCK,
    "PRE_ORDER": IN_STOCK,
    "PREORDER": IN_STOCK,
    "IN_STORE_ONLY": IN_STORE_ONLY,
    "SOLD_OUT": OUT_OF_STOCK,
    "COMING_SOON": UNAVAILABLE,
    "UNAVAILABLE": UNAVAILABLE,
    "DISCONTINUED": UNAVAILABLE,
    "NOT_AVAILABLE": OUT_OF_STOCK,
}

PC_STATES = {
    "AVAILABLE": IN_STOCK,
    "IN_STOCK": IN_STOCK,
    "PREORDER": IN_STOCK,
    "PRE_ORDER": IN_STOCK,
    "NOT_AVAILABLE": OUT_OF_STOCK,
    "SOLD_OUT": OUT_OF_STOCK,
    "COMING_SOON": UNAVAILABLE,
    "DISCONTINUED": UNAVAILABLE,
}

COSTCO_STATES = {
    "InStock": IN_STOCK,
    "OutOfStock": OUT_OF_STOCK,
    "PreOrder": IN_STOCK,
    "BackOrder": OUT_OF_STOCK,
    "SoldOut": OUT_OF_STOCK,
    "Discontinued": UNAVAILABLE,
}

MAX_POSTS = 30
STATUS_HREF = re.compile(r"/status/(\d+)")

SEARCH_WAIT_MS = 7_000
MIN_SEARCH_HTML = 10_000

# Costco product links carry /p/, .product., or productId=. The card text holds
# the first price on the card, and the anchor text is the product title. When
# the anchor has no text, the title is the card text before "Online Price".
SEARCH_EXTRACT_JS = """() => {
    const out = [];
    const anchors = [...document.querySelectorAll('a[href]')].filter(a =>
        /\\/p\\/|\\.product\\.|productId=/.test(a.getAttribute('href') || ''));
    for (const a of anchors) {
        const box = a.closest('div, li, article') || a;
        const text = (box.innerText || a.innerText || '').replace(/\\s+/g, ' ').trim();
        const price = (text.match(/\\$\\d[\\d,]*\\.\\d{2}/) || [null])[0];
        const anchorText = (a.innerText || '').replace(/\\s+/g, ' ').trim();
        const title = anchorText || text.split(/Online Price/i)[0].trim();
        out.push({ title, price, url: a.href });
    }
    const seen = new Set();
    return out.filter(card => {
        if (!card.url || seen.has(card.url)) return false;
        seen.add(card.url);
        return true;
    });
}"""


def normalize_price(text):
    if not isinstance(text, str):
        return None
    try:
        price = float(text.replace("$", "").replace(",", ""))
    except ValueError:
        return None
    return price if math.isfinite(price) else None


def offer_price(value):
    """A positive price from a JSON-LD value, or None.

    Costco publishes the price as a number, but a currency string with
    thousands separators shows up on some pages. Zero and negative prices are
    placeholders, not offers.
    """
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        price = float(value)
    elif isinstance(value, str):
        text = value.strip().replace("$", "").replace(",", "")
        if text == "":
            return None
        try:
            price = float(text)
        except ValueError:
            return None
    else:
        return None
    if not math.isfinite(price) or price <= 0:
        return None
    return price


def read_search_products(page):
    products = []
    for card in page.evaluate(SEARCH_EXTRACT_JS):
        if not isinstance(card, dict):
            continue
        product_url = card.get("url")
        if not isinstance(product_url, str) or product_url == "":
            continue
        title = card.get("title")
        products.append(
            {
                "title": title if isinstance(title, str) else "",
                "price": normalize_price(card.get("price")),
                "url": product_url,
            }
        )
    return products


def wait_for_timeline(page, timeout_ms=30_000, interval_ms=500):
    deadline = time.monotonic() + timeout_ms / 1000
    while True:
        try:
            items = page.query_selector_all(".timeline-item")
        except Exception:
            items = []
        if items:
            return items
        if time.monotonic() >= deadline:
            return []
        page.wait_for_timeout(interval_ms)


def read_post(item, base_url):
    link = item.query_selector(".tweet-date a")
    if link is None:
        return None
    href = link.get_attribute("href") or ""
    match = STATUS_HREF.search(href)
    if match is None:
        return None
    content = item.query_selector(".tweet-content")
    text = content.inner_text().strip() if content is not None else ""
    return {
        "id": match.group(1),
        "at": link.get_attribute("title") or "",
        "text": text,
        "url": urljoin(base_url, href),
    }


def log(message):
    print(message, file=sys.stderr, flush=True)


def clear_stale_lock(profile):
    """Chromium refuses to start when a crashed run left a SingletonLock behind.

    Remove the lock only when it names this host and a pid that is gone, so a
    genuinely running browser is never disturbed.
    """
    lock = os.path.join(profile, "SingletonLock")
    try:
        target = os.readlink(lock)
    except OSError:
        return
    host, _, pid_text = target.rpartition("-")
    try:
        pid = int(pid_text)
    except ValueError:
        return
    if host != socket.gethostname():
        return
    try:
        os.kill(pid, 0)
        return
    except ProcessLookupError:
        pass
    except PermissionError:
        return
    for name in ("SingletonLock", "SingletonCookie", "SingletonSocket"):
        try:
            os.unlink(os.path.join(profile, name))
        except OSError:
            pass
    log(f"cleared a stale browser profile lock left by pid {pid}")


def read_product_blocks(page):
    """Yield (name, sku, offers) for every Product JSON-LD block on the page."""
    html = page.content()
    for match in LD_JSON.finditer(html):
        try:
            data = json.loads(match.group(1))
        except json.JSONDecodeError:
            continue
        for block in data if isinstance(data, list) else [data]:
            if not isinstance(block, dict) or block.get("@type") != "Product":
                continue
            offers = block.get("offers")
            if isinstance(offers, dict):
                offers = [offers]
            yield block.get("name"), block.get("sku"), offers if isinstance(offers, list) else []


def read_product(page):
    """Read the first Product JSON-LD block. Returns (name, offers)."""
    for name, _sku, offers in read_product_blocks(page):
        return name, offers
    return None, []


def is_challenge_html(html):
    """True for a short challenge stub that carries Costco's KPSDK markers.

    Costco's 429 page is 864 bytes and names KPSDK and ips.js. A real product
    page is longer, so the length gate keeps a vendor script tag on a real page
    from reading as a challenge.
    """
    return len(html) < 2000 and ("KPSDK" in html or "ips.js" in html)


def is_challenge_page(page):
    """True only for a real challenge interstitial, not a vendor script tag."""
    try:
        if is_challenge_html(page.content()):
            return True
        return page.evaluate(
            """() => {
                for (const f of document.querySelectorAll('iframe')) {
                    if ((f.src || '').includes('captcha-delivery.com/captcha')) return true;
                }
                if (document.querySelector('#cmsg')) return true;
                const body = document.body ? document.body.innerText.trim() : '';
                return body.length < 40 && /^(pokemoncenter|bestbuy)\\.com$/i.test(document.title);
            }"""
        )
    except Exception:
        return False


class Adapter:
    """A retailer. Holds the warm page for one watch and reads its signal."""

    name = "base"
    min_interval_s = 5.0
    jsonld_ttl_s = 60.0

    def __init__(self, daemon):
        self.daemon = daemon

    def page_for(self, watch):
        return self.daemon.page_for(watch)

    def jsonld(self, watch, page):
        """Cached name and first-party price. Both change slowly."""
        cache = self.daemon.jsonld_cache.setdefault(watch["id"], {})
        age = time.time() - cache.get("at", 0)
        if cache.get("at") and age < self.jsonld_ttl_s:
            return cache["name"], cache["price"]
        name, offers = read_product(page)
        offer = first_party_offer(offers, watch.get("seller"))
        price = None if offer is None else offer["price"]
        cache.update({"at": time.time(), "name": name, "price": price})
        return name, price


class FixtureAdapter(Adapter):
    """A local storefront for proving the checkout driver end to end.

    Real purchases need a card this driver must never type, so the last step
    is proven against a page it can own. The localhost gate keeps this from
    ever being pointed at a retailer.
    """

    name = "fixture"
    min_interval_s = 0.0

    def observe(self, watch):
        host = re.match(r"https?://([^/:]+)", watch["url"]).group(1)
        if host not in ("127.0.0.1", "localhost"):
            raise ValueError(f"the fixture retailer only serves localhost, not {host}")
        page = self.page_for(watch)
        name, offers = read_product(page)
        offer = first_party_offer(offers, watch.get("seller"))
        if offer is None or offer["price"] is None:
            return OUT_OF_STOCK, None, "no first-party offer on the fixture page"
        return IN_STOCK, "Add to Cart", f"fixture price={offer['price']} name={name}"


class BestBuyAdapter(Adapter):
    """Reads the buy-box button state from Best Buy's fulfillment gateway.

    The JSON-LD availability lies for in-store-only stock, so the gateway's
    buttonState is the authority on whether a purchase is possible online.
    """

    name = "bestbuy"
    min_interval_s = 2.0

    def button_url(self, watch):
        variables = {
            "fulfillmentOptionsInput": {
                "buttonState": {
                    "context": "PDP",
                    "destinationZipCode": watch["zipCode"],
                },
                "sku": watch["sku"],
            }
        }
        return (
            "https://www.bestbuy.com/gateway/graphql/fulfillment?variables="
            + quote(json.dumps(variables, separators=(",", ":")))
        )

    def observe(self, watch):
        page = self.page_for(watch)
        result = page.evaluate(
            """async (u) => {
                const r = await fetch(u, {credentials: 'include', headers: {accept: 'application/json'}});
                return {status: r.status, body: await r.text()};
            }""",
            self.button_url(watch),
        )
        if result["status"] != 200:
            if is_challenge_page(page):
                return CHALLENGE, None, f"http {result['status']} + challenge"
            return ERROR, None, f"http {result['status']} from fulfillment gateway"
        payload = json.loads(result["body"])
        states = ((payload.get("data") or {}).get("fulfillmentOptions") or {}).get(
            "buttonStates"
        ) or []
        if not states:
            return UNKNOWN, None, "no buttonStates in fulfillment reply"
        state = str(states[0].get("buttonState") or "")
        availability = BB_BUTTON_STATES.get(state, UNKNOWN)
        evidence = f"buttonState={state}"
        return availability, states[0].get("displayText"), evidence


class CostcoAdapter(Adapter):
    """Reads the Product JSON-LD on a Costco product page.

    Costco publishes the offer with a price and an availability URL and no
    seller, because the listing is Costco's own. That JSON-LD is the buy-box
    signal here; there is no per-SKU gateway like Best Buy's.
    """

    name = "costco"
    min_interval_s = 60.0

    def product_for(self, watch, page):
        """The Product block for this watch, or (None, []) when it is ambiguous."""
        blocks = list(read_product_blocks(page))
        sku = watch.get("sku")
        if sku:
            for name, block_sku, offers in blocks:
                if block_sku is not None and str(block_sku) == str(sku):
                    return name, offers
            return None, []
        if len(blocks) == 1:
            name, _sku, offers = blocks[0]
            return name, offers
        return None, []

    def offer(self, watch, page):
        """The first new first-party offer, preferring one that is in stock."""
        wanted = (watch.get("seller") or "").strip().lower()
        _name, offers = self.product_for(watch, page)
        qualified = []
        for offer in offers:
            if not isinstance(offer, dict):
                continue
            seller = offer.get("seller")
            if seller is not None:
                if isinstance(seller, dict):
                    seller = seller.get("name")
                if not isinstance(seller, str) or seller.strip().lower() != wanted:
                    continue
            condition = offer.get("itemCondition")
            if condition is not None:
                if not isinstance(condition, str):
                    continue
                if condition.rsplit("/", 1)[-1].strip().lower() != NEW_CONDITION:
                    continue
            if offer_price(offer.get("price")) is None:
                continue
            qualified.append(offer)
        for offer in qualified:
            state = str(offer.get("availability") or "").rsplit("/", 1)[-1]
            if COSTCO_STATES.get(state) == IN_STOCK:
                return offer
        return qualified[0] if qualified else None

    def observe(self, watch):
        page = self.page_for(watch)
        page.goto(watch["url"], wait_until="domcontentloaded", timeout=45_000)
        self.daemon.jsonld_cache.pop(watch["id"], None)
        if is_challenge_page(page):
            return CHALLENGE, None, "challenge interstitial on product page"
        offer = self.offer(watch, page)
        if offer is None:
            return UNKNOWN, None, "no new first-party offer in the Product JSON-LD"
        state = str(offer.get("availability") or "").rsplit("/", 1)[-1]
        availability = COSTCO_STATES.get(state, UNKNOWN)
        price = offer_price(offer.get("price"))
        return availability, state or None, f"availability={state} price={price}"

    def jsonld(self, watch, page):
        """The name of the watch's Product block and its first-party price."""
        cache = self.daemon.jsonld_cache.setdefault(watch["id"], {})
        age = time.time() - cache.get("at", 0)
        if cache.get("at") and age < self.jsonld_ttl_s:
            return cache["name"], cache["price"]
        name, _offers = self.product_for(watch, page)
        offer = self.offer(watch, page)
        price = None if offer is None else offer_price(offer.get("price"))
        cache.update({"at": time.time(), "name": name, "price": price})
        return name, price


class PokemonCenterAdapter(Adapter):
    """Reads Pokemon Center's offer availability endpoint.

    The page's own fetch discovers the opaque offer id. Repeated direct calls
    trip DataDome, so the daemon rate-limits this adapter hard and reports a
    challenge as its own state instead of retrying into a blind hole.
    """

    name = "pokemoncenter"
    min_interval_s = 20.0

    def offer_id(self, watch, page):
        if watch.get("offerId"):
            return watch["offerId"]
        match = PC_OFFER_ID.search(page.content())
        if match is None:
            return None
        watch["offerId"] = match.group(1)
        return match.group(1)

    def observe(self, watch):
        page = self.page_for(watch)
        if is_challenge_page(page):
            return CHALLENGE, None, "challenge interstitial on product page"
        offer_id = self.offer_id(watch, page)
        if offer_id is None:
            return UNKNOWN, None, "could not discover the offer id on the page"
        result = page.evaluate(
            """async (u) => {
                const r = await fetch(u, {credentials: 'include', headers: {accept: 'application/json'}});
                return {status: r.status, body: await r.text()};
            }""",
            f"/tpci-ecommweb-api/product/status/{offer_id}",
        )
        body = result["body"]
        if result["status"] != 200 or "captcha-delivery" in body:
            return self.from_page(page, result["status"])
        try:
            payload = json.loads(body)
        except json.JSONDecodeError:
            return CHALLENGE, None, "product status returned non-JSON"
        availabilities = payload.get("_availability") or []
        if not availabilities:
            return UNKNOWN, None, "no _availability in product status"
        state = str(availabilities[0].get("state") or "")
        availability = PC_STATES.get(state, UNKNOWN)
        return availability, state, f"_availability.state={state}"

    def from_page(self, page, status):
        """The label the page shows, for when the status endpoint is blocked.

        The page is what a customer sees, so it is the honest fallback: on
        2026-12-04 the status endpoint returned a DataDome captcha while the
        same page rendered "UNAVAILABLE" next to the price.
        """
        try:
            page.reload(wait_until="domcontentloaded", timeout=45_000)
        except Exception as err:  # noqa: BLE001 - a failed reload is one observation
            return CHALLENGE, None, f"http {status} on product status, reload failed: {err}"
        try:
            page.wait_for_function(
                """() => /add to cart|add to bag|sold out|out of stock|unavailable|coming soon/i
                    .test(document.body ? document.body.innerText : '')""",
                timeout=8000,
            )
        except Exception:
            pass  # read whatever the page shows; a slow label is not a failure
        if is_challenge_page(page):
            return CHALLENGE, None, f"http {status} on product status, challenge on reload"
        try:
            text = page.inner_text("body")
        except Exception:
            return CHALLENGE, None, f"http {status} on product status, page unreadable"
        availability, label = page_availability(text)
        if availability is None:
            return CHALLENGE, None, f"http {status} on product status, no label on the page"
        return availability, label, f"page label {label!r} (status http {status})"


ADAPTERS = {
    BestBuyAdapter.name: BestBuyAdapter,
    CostcoAdapter.name: CostcoAdapter,
    PokemonCenterAdapter.name: PokemonCenterAdapter,
    FixtureAdapter.name: FixtureAdapter,
}

# Checkout vocabulary. The driver returns one of these and never invents one.
COMPLETED = "COMPLETED"
AT_PAYMENT = "AT_PAYMENT"
NEEDS_LOGIN = "NEEDS_LOGIN"
NEEDS_DETAILS = "NEEDS_DETAILS"
NOT_BUYABLE = "NOT_BUYABLE"
STOPPED_CEILING = "STOPPED_CEILING"
STOPPED_DEVIATION = "STOPPED_DEVIATION"
REFUSED = "REFUSED"

ADD_TO_CART_NAMES = [r"add to cart", r"add to bag"]
PLACE_ORDER_NAMES = [r"place order", r"place your order", r"submit order"]
CHECKOUT_NAMES = [r"checkout", r"check out", r"proceed to checkout"]
GUEST_NAMES = [r"continue as guest", r"check out as a guest"]

# A real confirmation can take longer than a fixed wait, and reporting a
# failure after the order was placed is a false negative on a real purchase.
CONFIRM_TIMEOUT_S = 45
CONFIRM_MARKERS = (
    "thank you",
    "thanks for your order",
    "order number",
    "order confirmed",
    "order is confirmed",
    "order placed",
)
CONFIRM_URL_MARKERS = ("confirmation", "order-confirmation", "checkout/success")

# What the checkout page still needs before Place Order is safe to click.
MISSING_FIELDS_JS = """() => {
    const visible = (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
    const missing = [];
    for (const el of document.querySelectorAll('input, select')) {
        if (el.type === 'hidden' || !visible(el) || el.disabled) continue;
        const empty = !String(el.value || '').trim();
        const required = el.required || el.getAttribute('aria-required') === 'true';
        const contact = ['email', 'tel'].includes(el.type) || /contact/i.test(el.name || '');
        if (empty && (required || contact)) missing.push(el.name || el.type);
    }
    return [...new Set(missing)];
}"""

LOGIN_MARKERS = re.compile(
    r"sign in|sign-in|log in|login|create an account|forgot password", re.IGNORECASE
)

# Best Buy marks each cart line with this test id. Other retailers fall back to
# counting the remove controls, one per line.
CART_JS = """() => {
    const priced = document.querySelectorAll('[data-testid="cart-item__price"]');
    if (priced.length > 0) {
        return {lines: priced.length, priceText: priced[0].innerText || ''};
    }
    const removes = [...document.querySelectorAll('button, a')].filter((el) => {
        const text = (el.innerText || el.textContent || '').trim().toLowerCase();
        return text === 'remove' || text === 'delete';
    });
    return {lines: removes.length, priceText: ''};
}"""


def click_text(page, names, timeout_ms=12_000):
    """Click the first visible button or link whose text matches a pattern.

    Finding retries until the deadline. Clicking happens at most once: a click
    can throw after it has already landed, and on a cart or order button a
    second click buys twice. Every caller verifies the result afterwards.
    """
    deadline = time.monotonic() + timeout_ms / 1000
    while time.monotonic() < deadline:
        for name in names:
            pattern = re.compile(name, re.IGNORECASE)
            for role in ("button", "link"):
                try:
                    locator = page.get_by_role(role, name=pattern)
                    if locator.count() == 0:
                        continue
                except Exception:
                    continue
                try:
                    locator.first.click(timeout=4000)
                except Exception as err:  # noqa: BLE001 - the click may still have landed
                    log(f"click {name!r} raised after dispatch: {err}")
                return name
        page.wait_for_timeout(400)
    return None


def screenshot(page, watch_id, step):
    directory = os.path.join(ORDERS_DIR, watch_id)
    os.makedirs(directory, exist_ok=True)
    path = os.path.join(directory, f"{int(time.time() * 1000)}-{step}.png")
    try:
        page.screenshot(path=path, full_page=True)
        return path
    except Exception as err:  # noqa: BLE001 - an audit image must not stop a purchase
        log(f"screenshot failed for {step}: {err}")
        return None


# Raw signals from a held page. The daemon reports what the page shows and
# Node decides what it means, so the classification stays unit-testable.
HOLD_SIGNALS_JS = """() => {
    const body = document.body ? document.body.innerText : '';
    const buttons = [];
    for (const el of document.querySelectorAll('button, a[role=button], [role=button]')) {
        const t = (el.innerText || el.getAttribute('aria-label') || '')
            .replace(/\\s+/g, ' ').trim();
        if (t && t.length <= 60) buttons.push(t);
    }
    let captcha = false;
    for (const f of document.querySelectorAll('iframe')) {
        if ((f.src || '').includes('captcha-delivery.com/captcha')) captcha = true;
    }
    return {
        url: location.href,
        title: document.title,
        textLength: body.length,
        text: body.slice(0, 3000),
        buttons: [...new Set(buttons)].slice(0, 25),
        hasCaptcha: captcha,
        jsonLdBlocks: document.querySelectorAll('script[type="application/ld+json"]').length,
    };
}"""


class SeatCooldown(RuntimeError):
    """The browser is waiting out a CloakBrowser seat before it can start."""


class Daemon:
    LAUNCH_RETRY_S = 30.0

    def __init__(self, headless=True):
        self.headless = headless
        self.context = None
        self.launch_failed_at = 0.0
        self.pages = {}
        self.cache = {}
        self.backoff = {}
        self.jsonld_cache = {}
        self.adapters = {}
        self.lead_page = None
        self.search_pages = {}
        self.holds = {}

    # --- browser lifecycle -------------------------------------------------

    def start(self):
        if self.context is not None:
            return
        # CloakBrowser allows one session and frees a seat a few minutes after
        # the holder goes away. Retrying the launch every tick hammers the
        # license server and keeps failing, so a failure buys a cooldown.
        if time.time() - self.launch_failed_at < self.LAUNCH_RETRY_S:
            raise SeatCooldown("browser launch is waiting out a seat cooldown")
        os.makedirs(PROFILE, exist_ok=True)
        clear_stale_lock(PROFILE)
        log(f"launching browser (profile {PROFILE})")
        try:
            self.context = launch_persistent_context(
                PROFILE, headless=self.headless, humanize=True
            )
        except Exception:
            self.launch_failed_at = time.time()
            raise
        self.pages.clear()

    def stop(self):
        if self.context is not None:
            try:
                self.context.close()
            finally:
                self.context = None
                self.pages.clear()
                self.holds.clear()
                self.lead_page = None
                self.search_pages.clear()

    def restart(self):
        log("restarting browser")
        try:
            self.stop()
        finally:
            self.start()

    def page_for(self, watch):
        self.start()
        page = self.pages.get(watch["id"])
        if page is not None and not page.is_closed():
            return page
        log(f"opening {watch['id']} at {watch['url']}")
        page = self.context.new_page()
        page.goto(watch["url"], wait_until="domcontentloaded", timeout=45_000)
        self.pages[watch["id"]] = page
        self.jsonld_cache.pop(watch["id"], None)
        return page

    # --- operations --------------------------------------------------------

    def adapter_for(self, watch):
        name = watch.get("retailer")
        if name not in ADAPTERS:
            raise ValueError(f"unknown retailer {name!r}")
        if name not in self.adapters:
            self.adapters[name] = ADAPTERS[name](self)
        return self.adapters[name]

    def observe(self, watch):
        adapter = self.adapter_for(watch)
        base = watch.get("minIntervalSec") or adapter.min_interval_s
        backoff = self.backoff.get(watch["id"], 1)
        interval = base * backoff
        cached = self.cache.get(watch["id"])
        now = time.time()
        if cached is not None and now - cached["at"] < interval:
            observation = dict(cached["observation"])
            observation["cached"] = True
            return observation

        started = time.time()
        try:
            availability, display, evidence = adapter.observe(watch)
        except SeatCooldown as err:
            log(f"{watch['id']}: {err}")
            availability, display, evidence = ERROR, None, str(err)
        except Exception as err:  # noqa: BLE001 - every failure is one observation
            log(f"{watch['id']}: {err}")
            traceback.print_exc(file=sys.stderr)
            self.pages.pop(watch["id"], None)
            availability, display, evidence = ERROR, None, str(err)

        # A challenge is the retailer asking for less traffic. Retrying at the
        # base interval keeps the block alive, so each challenge doubles the
        # wait up to CHALLENGE_BACKOFF_MAX, and one clean read resets it.
        if availability == CHALLENGE:
            self.backoff[watch["id"]] = min(backoff * 2, CHALLENGE_BACKOFF_MAX)
            log(
                f"{watch['id']}: challenged ({evidence}), "
                f"next check in {interval * 2:.0f}s"
            )
        elif availability not in (ERROR, UNKNOWN):
            self.backoff.pop(watch["id"], None)

        page = self.pages.get(watch["id"])
        name, price = (None, None)
        if page is not None and not page.is_closed():
            try:
                name, price = adapter.jsonld(watch, page)
            except Exception as err:  # noqa: BLE001 - price is secondary
                log(f"{watch['id']}: jsonld read failed: {err}")

        observation = {
            "id": watch["id"],
            "label": watch.get("label"),
            "retailer": watch.get("retailer"),
            "url": watch["url"],
            "availability": availability,
            "display": display,
            "evidence": evidence,
            "price": price,
            "name": name,
            "seller": watch.get("seller"),
            "maxPrice": watch.get("maxPrice"),
            "checkedAt": time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime()) + "Z",
            "latencyMs": round((time.time() - started) * 1000),
            "cached": False,
        }
        self.cache[watch["id"]] = {"at": time.time(), "observation": observation}
        return observation

    def read_leads(self, url):
        """Read a Nitter timeline in the same browser the watches use.

        CloakBrowser allows one session, so the lead feed cannot launch a
        browser of its own without starving the watches.
        """
        self.start()
        page = self.lead_page
        if page is None or page.is_closed():
            page = self.context.new_page()
            self.lead_page = page
        page.goto(url, wait_until="domcontentloaded", timeout=45_000)
        items = wait_for_timeline(page)
        if not items:
            raise ValueError("No timeline items after 30 seconds")
        posts = []
        for item in items:
            try:
                post = read_post(item, url)
            except Exception:
                post = None
            if post is None:
                continue
            posts.append(post)
            if len(posts) >= MAX_POSTS:
                break
        if not posts:
            raise ValueError("No timeline item had a status link")
        return posts

    def read_search(self, url):
        """Read the product cards from a search page in the watches' browser."""
        self.start()
        page = self.search_pages.get(url)
        if page is None or page.is_closed():
            page = self.context.new_page()
            self.search_pages[url] = page
        page.goto(url, wait_until="domcontentloaded", timeout=45_000)
        page.wait_for_timeout(SEARCH_WAIT_MS)
        if is_challenge_page(page):
            raise ValueError("search page is a bot challenge")
        title = (page.title() or "").strip()
        html = page.content()
        if title == "" or len(html) < MIN_SEARCH_HTML:
            raise ValueError("search page did not load")
        if "not able to find a match" in html.lower():
            raise ValueError("search page reports no match")
        return read_search_products(page)

    # --- holds -------------------------------------------------------------

    def hold_start(self, hold_id, url):
        """Open a page and leave it open. A waiting room must never reload,
        because a reload gives up the place in line."""
        self.start()
        page = self.holds.get(hold_id)
        if page is not None and not page.is_closed():
            return self.hold_signals(hold_id)
        log(f"holding {hold_id} at {url}")
        page = self.context.new_page()
        page.goto(url, wait_until="domcontentloaded", timeout=45_000)
        self.holds[hold_id] = page
        return self.hold_signals(hold_id)

    def hold_signals(self, hold_id):
        page = self.holds.get(hold_id)
        if page is None or page.is_closed():
            raise ValueError(f"no open page for hold {hold_id}")
        return page.evaluate(HOLD_SIGNALS_JS)

    def hold_stop(self, hold_id):
        page = self.holds.pop(hold_id, None)
        if page is not None and not page.is_closed():
            page.close()
        return {"ok": True, "stopped": hold_id}

    # --- checkout ----------------------------------------------------------

    def checkout(self, intent, watch):
        """Drive one armed order as far as the intent allows.

        Every guard runs before the action it protects, and every step leaves a
        screenshot, so a purchase can be audited afterwards.
        """
        steps = []

        def step(name, detail, page=None):
            shot = screenshot(page, watch["id"], name) if page is not None else None
            steps.append({"step": name, "detail": detail, "screenshot": shot})
            log(f"checkout {watch['id']} {name}: {detail}")

        def done(status, **extra):
            return {"status": status, "steps": steps, **extra}

        page = self.page_for(watch)
        if is_challenge_page(page):
            step("precondition", "challenge on the product page", page)
            return done(CHALLENGE)

        # Re-read the retailer instead of trusting a cached observation.
        self.cache.pop(watch["id"], None)
        observation = self.observe(watch)
        step("precondition", f"{observation['availability']} price={observation['price']}")

        if observation["availability"] != IN_STOCK:
            return done(NOT_BUYABLE, availability=observation["availability"])

        price = observation["price"]
        ceiling = watch.get("maxPrice")
        if price is None:
            step("precondition", "no new first-party offer on the page", page)
            return done(REFUSED)
        if ceiling is not None and price > ceiling:
            step("precondition", f"price {price} is above the {ceiling} ceiling", page)
            return done(REFUSED)
        if price * intent["quantity"] > intent["maxTotal"]:
            step("precondition", f"{price} x {intent['quantity']} exceeds {intent['maxTotal']}", page)
            return done(STOPPED_CEILING, price=price)

        # The buy box is server-rendered but inert until the bundle hydrates,
        # and a click before that lands on nothing.
        try:
            page.wait_for_load_state("load", timeout=30_000)
        except Exception:
            pass

        if intent["quantity"] > 1:
            selected = self.set_quantity(page, intent["quantity"])
            step("quantity", f"requested {intent['quantity']}: {selected}", page)
            if selected != intent["quantity"]:
                return done(STOPPED_DEVIATION, detail="could not set the quantity")

        # An empty cart has no badge at all, so absence is the baseline zero.
        badge = watch.get("retailer") in ("bestbuy", "fixture")
        before = (self.cart_count(page) or "0") if badge else None
        clicked = click_text(page, ADD_TO_CART_NAMES)
        step("add_to_cart", clicked or "no add-to-cart control", page)
        if clicked is None:
            return done(STOPPED_DEVIATION, detail="no add-to-cart control")

        # The cart page renders whatever the add request has committed, so
        # navigating before the site acknowledges the add reads a stale cart.
        if before is not None:
            try:
                page.wait_for_function(
                    """(before) => {
                        const el = document.querySelector('[data-testid="cart-count"]');
                        const now = el ? (el.innerText || el.textContent || '').trim() : '0';
                        return now !== before;
                    }""",
                    arg=before,
                    timeout=10_000,
                )
            except Exception:
                pass

        origin = re.match(r"https?://[^/]+", watch["url"]).group(0)
        page.goto(origin + "/cart", wait_until="domcontentloaded", timeout=45_000)
        try:
            page.wait_for_function(
                """() => document.querySelector('[data-testid="cart-item__price"]')
                    || /cart is empty/i.test(document.body.innerText)""",
                timeout=8000,
            )
        except Exception:
            pass
        cart = self.read_cart(page)
        if cart is None:
            step("cart", "could not read the cart", page)
            return done(STOPPED_DEVIATION, detail="could not read the cart")
        if cart["lines"] == 0:
            step("cart", "add to cart did not register", page)
            return done(STOPPED_DEVIATION, detail="add to cart did not register")
        if cart["lines"] > 1:
            # Clearing the rest of the cart would be a destructive act outside
            # the intent, and its total would be other items plus this one.
            detail = f"the cart held {cart['lines'] - 1} item(s) before this order; clear it and retry"
            step("cart", detail, page)
            return done(STOPPED_DEVIATION, detail=detail)
        expected = price * intent["quantity"]
        if cart["lineTotal"] is not None and abs(cart["lineTotal"] - expected) > 0.01:
            detail = (
                f"the cart line is {cart['lineTotal']}, not the {expected} "
                f"for {intent['quantity']} unit(s)"
            )
            step("cart", detail, page)
            return done(STOPPED_DEVIATION, detail=detail)
        text = page.inner_text("body")
        total = read_total(text)
        step("cart", f"1 line item, total={total}")

        if total is None:
            return done(STOPPED_DEVIATION, detail="could not read the cart total")
        if total > intent["maxTotal"]:
            step("cart_ceiling", f"total {total} exceeds {intent['maxTotal']}", page)
            return done(STOPPED_CEILING, total=total)

        if not intent["completeWithoutMe"]:
            step("stop", "intent does not allow completing the order", page)
            return done(AT_PAYMENT, total=total)

        clicked = click_text(page, CHECKOUT_NAMES)
        step("checkout", clicked or "no checkout control", page)
        if clicked is None:
            return done(STOPPED_DEVIATION, detail="no checkout control")

        page.wait_for_timeout(2000)
        if self.needs_login(page):
            clicked = click_text(page, GUEST_NAMES, timeout_ms=6000)
            if clicked is None:
                step("login", "the site wants a sign-in before payment", page)
                return done(NEEDS_LOGIN)
            page.wait_for_timeout(4000)
            # A guest session has no saved payment, and this driver never types
            # a card. Walk nothing, report what the page asks for, and stop.
            detail = "guest checkout needs " + self.guest_shortfall(page)
            step("guest", detail, page)
            return done(NEEDS_DETAILS, detail=detail, total=total)

        # A signed-in checkout is a short wizard: contact, pickup, payment.
        # Place Order is never clicked without a selected payment method, and
        # running out of Continue steps is a shortfall, not a green light.
        ready = False
        for _ in range(4):
            form = self.read_checkout_form(page)
            if form is None:
                return done(STOPPED_DEVIATION, detail="could not read the checkout form")
            if form["paid"] and form["placeOrder"]:
                ready = True
                break
            if not form["next"]:
                break
            clicked = click_text(page, [r"continue"])
            step("continue", clicked or "no continue control", page)
            if clicked is None:
                return done(STOPPED_DEVIATION, detail="no continue control")
            page.wait_for_timeout(3000)

        if not ready:
            detail = "checkout needs " + (", ".join(form["missing"]) or "a payment method")
            step("details", detail, page)
            return done(NEEDS_DETAILS, detail=detail, total=total)

        text = page.inner_text("body")
        total = read_total(text)
        if total is not None and total > intent["maxTotal"]:
            step("payment_ceiling", f"total {total} exceeds {intent['maxTotal']}", page)
            return done(STOPPED_CEILING, total=total)

        clicked = click_text(page, PLACE_ORDER_NAMES)
        step("place_order", clicked or "no place-order control", page)
        if clicked is None:
            return done(AT_PAYMENT, total=total, detail="no place-order control found")

        confirmed = False
        deadline = time.time() + CONFIRM_TIMEOUT_S
        while time.time() < deadline:
            page.wait_for_timeout(500)
            try:
                text = page.inner_text("body").lower()
                url = page.url.lower()
            except Exception:  # noqa: BLE001 - the page can navigate mid-read
                continue
            if any(marker in text for marker in CONFIRM_MARKERS) or any(
                marker in url for marker in CONFIRM_URL_MARKERS
            ):
                confirmed = True
                break

        step("confirmation", "found a confirmation" if confirmed else "no confirmation after waiting", page)
        if confirmed:
            return done(COMPLETED, total=total)
        return done(STOPPED_DEVIATION, total=total, detail="no confirmation after placing the order")

    def guest_shortfall(self, page):
        """What the guest checkout form still asks for, in plain words.

        Locators pierce the shadow DOM the checkout renders its fields in, so
        this reads what the customer sees rather than what a raw DOM query can
        reach.
        """
        needs = []
        try:
            for field in page.locator('input[type="email"], input[type="tel"]').all():
                if field.is_visible() and not (field.input_value() or "").strip():
                    kind = field.get_attribute("type")
                    needs.append("an email address" if kind == "email" else "a phone number")
        except Exception:
            pass
        try:
            paid = page.locator('input[type="radio"]:checked').count() > 0
            paid = paid or bool(re.search(r"ending in\s*\d{4}", page.inner_text("body"), re.I))
        except Exception:
            paid = False
        if not paid:
            needs.append("a payment method")
        return ", ".join(dict.fromkeys(needs)) or "details the driver does not have"

    def read_checkout_form(self, page):
        """What the checkout still needs, or None when unreadable.

        The field scan is a raw DOM query, but payment and the buttons go
        through locators because the checkout renders its fields in a shadow
        root that querySelectorAll cannot reach.
        """
        try:
            missing = page.evaluate(MISSING_FIELDS_JS)
            paid = page.locator('input[type="radio"]:checked').count() > 0
            paid = paid or bool(re.search(r"ending in\s*\d{4}", page.inner_text("body"), re.I))
            place = page.get_by_role("button", name=re.compile(r"^place order$", re.I))
            nxt = page.get_by_role("button", name=re.compile(r"^continue$", re.I))
            return {
                "missing": missing,
                "paid": paid,
                "placeOrder": place.count() > 0
                and place.first.is_visible()
                and place.first.is_enabled(),
                "next": nxt.count() > 0 and nxt.first.is_visible() and nxt.first.is_enabled(),
            }
        except Exception:
            return None

    def read_cart(self, page):
        """The cart's line count and first line total, or None when unreadable."""
        try:
            raw = page.evaluate(CART_JS)
        except Exception:
            return None
        return {
            "lines": int(raw.get("lines") or 0),
            "lineTotal": read_price(raw.get("priceText") or ""),
        }

    def cart_count(self, page):
        """The header cart badge text, or None when the page has no badge."""
        try:
            return page.evaluate(
                """() => {
                    const el = document.querySelector('[data-testid="cart-count"]');
                    return el ? (el.innerText || el.textContent || '').trim() : null;
                }"""
            )
        except Exception:
            return None

    def set_quantity(self, page, quantity):
        """Set a quantity dropdown. Returns the value the page accepted."""
        try:
            selects = page.query_selector_all("select")
            for select in selects:
                try:
                    page.select_option(
                        f"select[name='{select.get_attribute('name')}']", str(quantity)
                    )
                    page.wait_for_timeout(800)
                    return quantity
                except Exception:
                    continue
        except Exception:
            pass
        return None

    def needs_login(self, page):
        try:
            if page.query_selector("input[type='password']") is not None:
                return True
        except Exception:
            pass
        try:
            text = page.inner_text("body")
        except Exception:
            return False
        return len(LOGIN_MARKERS.findall(text)) > 0 and "order" not in text.lower()

    def handle(self, request):
        op = request.get("op")
        if op == "observe":
            watch = request["watch"]
            return {"ok": True, "observation": self.observe(watch)}
        if op == "leads":
            return {"ok": True, "posts": self.read_leads(request["url"])}
        if op == "search":
            return {"ok": True, "products": self.read_search(request["url"])}
        if op == "hold:start":
            return {"ok": True, "signals": self.hold_start(request["holdId"], request["url"])}
        if op == "hold:poll":
            return {"ok": True, "signals": self.hold_signals(request["holdId"])}
        if op == "hold:stop":
            return self.hold_stop(request["holdId"])
        if op == "checkout":
            return {"ok": True, "result": self.checkout(request["intent"], request["watch"])}
        if op == "ping":
            return {"ok": True, "pong": True}
        if op == "restart":
            self.restart()
            return {"ok": True, "restarted": True}
        if op == "quit":
            return {"ok": True, "quit": True}
        return {"ok": False, "error": f"unknown op {op!r}"}


def main():
    headless = "--headed" not in sys.argv
    daemon = Daemon(headless=headless)

    def shutdown(signum, _frame):
        log(f"received signal {signum}, closing the browser")
        daemon.stop()
        sys.exit(0)

    signal.signal(signal.SIGTERM, shutdown)
    signal.signal(signal.SIGINT, shutdown)

    # A browser that will not start is one bad observation, not a reason to
    # exit: the poller would respawn the process into the same failure.
    try:
        daemon.start()
    except Exception as err:  # noqa: BLE001 - requests report the failure
        log(f"browser did not start: {err}")
    print(json.dumps({"type": "ready"}), flush=True)

    for line in sys.stdin:
        line = line.strip()
        if line == "":
            continue
        try:
            request = json.loads(line)
        except json.JSONDecodeError as err:
            print(json.dumps({"ok": False, "error": f"bad JSON: {err}"}), flush=True)
            continue

        try:
            reply = daemon.handle(request)
        except Exception as err:  # noqa: BLE001 - a bad request must not kill the daemon
            log(f"request failed: {err}")
            traceback.print_exc(file=sys.stderr)
            reply = {"ok": False, "error": str(err)}

        reply["id"] = request.get("id")
        print(json.dumps(reply), flush=True)
        if reply.get("quit"):
            break

    daemon.stop()


if __name__ == "__main__":
    main()
