"""Regression tests for the daemon adapters.

The fake page serves HTML from a dict the test flips between checks, so no
browser launches and the deployed profile is never touched.
"""

import json
import os
import sys
import unittest

sys.path.insert(
    0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "fetcher")
)

import daemon  # noqa: E402


def product_html(availability, price):
    block = {
        "@context": "https://schema.org",
        "@type": "Product",
        "name": "Pokemon TCG: 30th Celebration Ultra-Premium Collection, 2-Pack",
        "offers": {
            "@type": "Offer",
            "price": price,
            "priceCurrency": "USD",
            "availability": f"https://schema.org/{availability}",
        },
    }
    return (
        "<html><head><title>Costco</title>"
        f'<script type="application/ld+json">{json.dumps(block)}</script>'
        "</head><body>product page</body></html>"
    )


class FakePage:
    def __init__(self, server):
        self.server = server
        self.html = ""
        self.gotos = 0

    def goto(self, url, **kwargs):
        self.gotos += 1
        self.html = self.server["html"]
        return self

    def content(self):
        return self.html

    def title(self):
        return self.server.get("title", "Costco")

    def wait_for_timeout(self, ms):
        pass

    def evaluate(self, js, *args):
        return False

    def is_closed(self):
        return False


class FakeContext:
    def __init__(self, page):
        self.page = page

    def new_page(self):
        return self.page


WATCH = {
    "id": "costco-upc-2pack",
    "url": "https://www.costco.com/p/-/4201063569",
    "retailer": "costco",
    "seller": "Costco",
    "maxPrice": 287.99,
}

BUNDLE = "Pokemon TCG: 30th Celebration Ultra-Premium Collection, 2-Pack Day & Night"
ETB = "Pokemon TCG: 30th Celebration Elite Trainer Box"
SKU_WATCH = {**WATCH, "sku": "2007501"}


def offer(price, availability="InStock", seller=None, condition=None):
    value = {
        "@type": "Offer",
        "price": price,
        "priceCurrency": "USD",
        "availability": f"https://schema.org/{availability}",
    }
    if seller is not None:
        value["seller"] = {"@type": "Organization", "name": seller}
    if condition is not None:
        value["itemCondition"] = f"https://schema.org/{condition}"
    return value


def product_block(name, offers, sku=None):
    block = {
        "@context": "https://schema.org",
        "@type": "Product",
        "name": name,
        "offers": offers,
    }
    if sku is not None:
        block["sku"] = sku
    return block


def page_html(*blocks):
    scripts = "".join(
        f'<script type="application/ld+json">{json.dumps(block)}</script>'
        for block in blocks
    )
    return f"<html><head><title>Costco</title>{scripts}</head><body>product page</body></html>"


def observe(html, watch=WATCH):
    page = FakePage({"html": html})
    watcher = daemon.Daemon(headless=True)
    watcher.start = lambda: None
    watcher.context = FakeContext(page)
    watcher.pages = {}
    return watcher.observe(watch)


class CostcoObserveTest(unittest.TestCase):
    def test_a_restock_after_the_first_check_reads_the_fresh_page(self):
        server = {"html": product_html("OutOfStock", 287.99)}
        page = FakePage(server)
        watcher = daemon.Daemon(headless=True)
        watcher.start = lambda: None
        watcher.context = FakeContext(page)
        watcher.pages = {}

        first = watcher.observe(WATCH)
        server["html"] = product_html("InStock", 287.99)
        # Drop the 60s observation cache so this second check reaches the adapter.
        watcher.cache.clear()
        second = watcher.observe(WATCH)

        self.assertEqual(first["availability"], daemon.OUT_OF_STOCK)
        self.assertEqual(second["availability"], daemon.IN_STOCK)
        self.assertEqual(page.gotos, 3)


class CostcoOfferSelectionTest(unittest.TestCase):
    def test_a_marketplace_only_offer_is_not_a_costco_offer(self):
        html = page_html(product_block(BUNDLE, [offer(250, seller="TCG Reseller")]))
        result = observe(html)

        self.assertEqual(result["availability"], daemon.UNKNOWN)
        self.assertIsNone(result["price"])

    def test_a_marketplace_offer_does_not_hide_a_later_costco_offer(self):
        html = page_html(
            product_block(
                BUNDLE,
                [
                    offer(250, seller="TCG Reseller"),
                    offer(287.99, availability="OutOfStock", seller="Costco"),
                ],
            )
        )
        result = observe(html)

        self.assertEqual(result["availability"], daemon.OUT_OF_STOCK)
        self.assertEqual(result["price"], 287.99)

    def test_a_used_offer_does_not_hide_a_later_costco_offer(self):
        html = page_html(
            product_block(
                BUNDLE,
                [
                    offer(199.99, seller="Costco", condition="UsedCondition"),
                    offer(287.99, availability="OutOfStock", seller="Costco"),
                ],
            )
        )
        result = observe(html)

        self.assertEqual(result["availability"], daemon.OUT_OF_STOCK)
        self.assertEqual(result["price"], 287.99)

    def test_an_in_store_offer_does_not_hide_a_buyable_offer(self):
        html = page_html(
            product_block(
                BUNDLE,
                [
                    offer(250, availability="InStoreOnly", seller="Costco"),
                    offer(287.99, availability="InStock", seller="Costco"),
                ],
            )
        )
        result = observe(html)

        self.assertEqual(result["availability"], daemon.IN_STOCK)
        self.assertEqual(result["price"], 287.99)

    def test_the_watch_sku_picks_its_product_block(self):
        html = page_html(
            product_block(ETB, [offer(49.99, seller="Costco")], sku="9999999"),
            product_block(
                BUNDLE,
                [offer(287.99, availability="OutOfStock", seller="Costco")],
                sku="2007501",
            ),
        )
        result = observe(html, SKU_WATCH)

        self.assertEqual(result["availability"], daemon.OUT_OF_STOCK)
        self.assertEqual(result["price"], 287.99)
        self.assertEqual(result["name"], BUNDLE)

    def test_a_zero_price_is_not_an_offer(self):
        html = page_html(product_block(BUNDLE, [offer(0, seller="Costco")]))
        result = observe(html)

        self.assertEqual(result["availability"], daemon.UNKNOWN)
        self.assertIsNone(result["price"])

    def test_an_empty_string_price_is_not_an_offer(self):
        html = page_html(product_block(BUNDLE, [offer("", seller="Costco")]))
        result = observe(html)

        self.assertEqual(result["availability"], daemon.UNKNOWN)
        self.assertIsNone(result["price"])

    def test_a_currency_string_price_is_read(self):
        html = page_html(product_block(BUNDLE, [offer("$287.99", seller="Costco")]))
        result = observe(html)

        self.assertEqual(result["availability"], daemon.IN_STOCK)
        self.assertEqual(result["price"], 287.99)


class OfferPriceTest(unittest.TestCase):
    def test_accepts_numbers_and_currency_strings(self):
        self.assertEqual(daemon.offer_price(287.99), 287.99)
        self.assertEqual(daemon.offer_price(288), 288.0)
        self.assertEqual(daemon.offer_price("$1,287.99"), 1287.99)

    def test_rejects_placeholders_and_non_numbers(self):
        for value in [None, 0, -1, "", "$", "free", True, float("nan"), float("inf")]:
            self.assertIsNone(daemon.offer_price(value), value)


class CostcoSearchTest(unittest.TestCase):
    def test_a_no_match_page_is_a_failed_search_not_an_empty_result(self):
        html = (
            "<html><head><title>Costco</title></head><body>"
            + ("search results " * 1000)
            + "We're sorry. We were not able to find a match."
            + '<a href="/p/100123.product.html">Pokemon TCG 30th Celebration</a>'
            + "</body></html>"
        )
        page = FakePage({"html": html})
        watcher = daemon.Daemon(headless=True)
        watcher.start = lambda: None
        watcher.context = FakeContext(page)
        watcher.search_pages = {}

        with self.assertRaisesRegex(ValueError, "no match"):
            watcher.read_search("https://www.costco.com/s?keyword=pokemon+30th+celebration")


class ChallengeHtmlTest(unittest.TestCase):
    def test_a_short_kpsdk_stub_is_a_challenge(self):
        html = '<html><head><script src="/ips.js"></script></head><body>KPSDK</body></html>'

        self.assertTrue(daemon.is_challenge_html(html))

    def test_a_longer_page_without_the_markers_is_not_a_challenge(self):
        html = "<html><body>" + ("product page " * 200) + "</body></html>"

        self.assertFalse(daemon.is_challenge_html(html))


PC_WATCH = {
    "id": "pc-upc-day",
    "url": "https://www.pokemoncenter.com/product/10-10448-121",
    "retailer": "pokemoncenter",
    "offerId": "offer=",
    "seller": "Pok\u00e9mon Center",
    "maxPrice": 179.99,
}


class PokemonCenterPage(FakePage):
    """Answers the status fetch from the server dict and counts the calls."""

    def __init__(self, server):
        super().__init__(server)
        self.status_calls = 0
        self.reloads = 0

    def evaluate(self, js, *args):
        if "fetch(" in js:
            self.status_calls += 1
            return self.server["status"]
        return False

    def reload(self, **kwargs):
        self.reloads += 1


class PokemonCenterHaltTest(unittest.TestCase):
    def watcher(self, server):
        page = PokemonCenterPage(server)
        watcher = daemon.Daemon(headless=True)
        watcher.start = lambda: None
        watcher.context = FakeContext(page)
        watcher.pages = {}
        return watcher, page

    def test_a_challenge_stops_the_watch_without_a_reload(self):
        server = {
            "html": "<html><head><title>Pokemon Center</title></head></html>",
            "status": {"status": 403, "body": "https://geo.captcha-delivery.com/captcha"},
        }
        watcher, page = self.watcher(server)
        first = watcher.observe(PC_WATCH)
        self.assertEqual(first["availability"], daemon.CHALLENGE)
        self.assertIn("stopped until restart", first["evidence"])

        # Even once the block lifts and the interval passes, the halted watch
        # makes no further request until the daemon restarts.
        server["status"] = {
            "status": 200,
            "body": json.dumps({"_availability": [{"state": "AVAILABLE"}]}),
        }
        watcher.cache["pc-upc-day"]["at"] = 0
        second = watcher.observe(PC_WATCH)
        self.assertEqual(second["availability"], daemon.CHALLENGE)
        self.assertTrue(second["cached"])
        self.assertEqual(page.status_calls, 1)
        self.assertEqual(page.reloads, 0)

    def test_a_clean_read_waits_thirty_minutes(self):
        server = {
            "html": "<html><head><title>Pokemon Center</title></head></html>",
            "status": {
                "status": 200,
                "body": json.dumps({"_availability": [{"state": "NOT_AVAILABLE"}]}),
            },
        }
        watcher, page = self.watcher(server)
        self.assertEqual(watcher.observe(PC_WATCH)["availability"], daemon.OUT_OF_STOCK)
        watcher.cache["pc-upc-day"]["at"] -= 1799
        self.assertTrue(watcher.observe(PC_WATCH)["cached"])
        watcher.cache["pc-upc-day"]["at"] -= 2
        self.assertFalse(watcher.observe(PC_WATCH)["cached"])
        self.assertEqual(page.status_calls, 2)


if __name__ == "__main__":
    unittest.main()
