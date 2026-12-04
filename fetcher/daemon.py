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
import os
import re
import signal
import socket
import sys
import time
import traceback
from urllib.parse import quote, urljoin

from cloakbrowser import launch_persistent_context

PROFILE = "/Users/rchoi/Developer/personal/pokemon-card-watcher/.state/profile"

# Availability vocabulary. Ordered from most to least actionable.
IN_STOCK = "IN_STOCK"
IN_STORE_ONLY = "IN_STORE_ONLY"
QUEUED = "QUEUED"
OUT_OF_STOCK = "OUT_OF_STOCK"
UNAVAILABLE = "UNAVAILABLE"
CHALLENGE = "CHALLENGE"
UNKNOWN = "UNKNOWN"
ERROR = "ERROR"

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

MAX_POSTS = 30
STATUS_HREF = re.compile(r"/status/(\d+)")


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


def first_party_price(offers, seller, max_price):
    """The price of the first offer from the named seller inside the ceiling.

    A page with no such offer is a marketplace-only page, and its price is
    unknown rather than merely high.
    """
    wanted = (seller or "").strip().lower()
    for offer in offers:
        if not isinstance(offer, dict):
            continue
        name = offer.get("seller")
        if isinstance(name, dict):
            name = name.get("name")
        if not isinstance(name, str) or name.strip().lower() != wanted:
            continue
        price = offer.get("price")
        if isinstance(price, bool):
            price = None
        if isinstance(price, str):
            try:
                price = float(price)
            except ValueError:
                price = None
        if not isinstance(price, (int, float)):
            price = None
        if max_price is not None and price is not None and price > max_price:
            continue
        return price
    return None


def read_product(page):
    """Read the first Product JSON-LD block. Returns (name, offers)."""
    html = page.content()
    for match in LD_JSON.finditer(html):
        try:
            data = json.loads(match.group(1))
        except json.JSONDecodeError:
            continue
        for block in data if isinstance(data, list) else [data]:
            if isinstance(block, dict) and block.get("@type") == "Product":
                offers = block.get("offers")
                if isinstance(offers, dict):
                    offers = [offers]
                return block.get("name"), offers if isinstance(offers, list) else []
    return None, []


def is_challenge_page(page):
    """True only for a real challenge interstitial, not a vendor script tag."""
    try:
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
        price = first_party_price(offers, watch.get("seller"), watch.get("maxPrice"))
        cache.update({"at": time.time(), "name": name, "price": price})
        return name, price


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
            return CHALLENGE, None, f"http {result['status']} on product status"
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


ADAPTERS = {
    BestBuyAdapter.name: BestBuyAdapter,
    PokemonCenterAdapter.name: PokemonCenterAdapter,
}


class Daemon:
    def __init__(self, headless=True):
        self.headless = headless
        self.context = None
        self.pages = {}
        self.cache = {}
        self.jsonld_cache = {}
        self.adapters = {}
        self.lead_page = None

    # --- browser lifecycle -------------------------------------------------

    def start(self):
        if self.context is not None:
            return
        os.makedirs(PROFILE, exist_ok=True)
        clear_stale_lock(PROFILE)
        log(f"launching browser (profile {PROFILE})")
        self.context = launch_persistent_context(PROFILE, headless=self.headless, humanize=True)
        self.pages.clear()

    def stop(self):
        if self.context is not None:
            try:
                self.context.close()
            finally:
                self.context = None
                self.pages.clear()
                self.lead_page = None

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
        interval = watch.get("minIntervalSec") or adapter.min_interval_s
        cached = self.cache.get(watch["id"])
        now = time.time()
        if cached is not None and now - cached["at"] < interval:
            observation = dict(cached["observation"])
            observation["cached"] = True
            return observation

        started = time.time()
        try:
            availability, display, evidence = adapter.observe(watch)
        except Exception as err:  # noqa: BLE001 - every failure is one observation
            log(f"{watch['id']}: {err}")
            traceback.print_exc(file=sys.stderr)
            self.pages.pop(watch["id"], None)
            availability, display, evidence = ERROR, None, str(err)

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

    def handle(self, request):
        op = request.get("op")
        if op == "observe":
            watch = request["watch"]
            return {"ok": True, "observation": self.observe(watch)}
        if op == "leads":
            return {"ok": True, "posts": self.read_leads(request["url"])}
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

    daemon.start()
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
