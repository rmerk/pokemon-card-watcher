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
        self.reloads = 0

    def goto(self, url, **kwargs):
        self.gotos += 1
        self.html = self.server["html"]
        return self

    def reload(self, **kwargs):
        self.reloads += 1
        self.html = self.server["html"]
        return self

    def content(self):
        return self.html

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
        self.assertEqual(page.reloads, 0)


if __name__ == "__main__":
    unittest.main()
