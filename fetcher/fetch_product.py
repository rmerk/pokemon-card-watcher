#!/usr/bin/env python3
"""Fetch one product page's name and every offer from its JSON-LD.

Usage: fetch_product.py <product-url>

Prints one JSON line to stdout. Exits 0 on success, 1 on any failure.
"""

import json
import math
import re
import sys
import time

try:
    from cloakbrowser import launch
except Exception as err:  # noqa: BLE001 - the JSON contract covers import failures too
    print(json.dumps({"ok": False, "error": f"Cannot import cloakbrowser: {err}"}))
    sys.exit(1)

TIMEOUT_MS = 45_000
LD_JSON = re.compile(
    r'<script[^>]*type=["\']application/ld\+json["\'][^>]*>(.*?)</script>',
    re.DOTALL | re.IGNORECASE,
)


def find_product(html):
    for match in LD_JSON.finditer(html):
        try:
            data = json.loads(match.group(1))
        except json.JSONDecodeError:
            continue
        blocks = data if isinstance(data, list) else [data]
        for block in blocks:
            if isinstance(block, dict) and block.get("@type") == "Product":
                return block
    return None


def wait_for_product(page, timeout_ms=15_000, interval_ms=500):
    deadline = time.monotonic() + timeout_ms / 1000
    while True:
        try:
            product = find_product(page.content())
        except Exception:
            product = None
        if product is not None:
            return product
        if time.monotonic() >= deadline:
            return None
        page.wait_for_timeout(interval_ms)


def read_offers(product):
    offers = product.get("offers")
    if isinstance(offers, dict):
        offers = [offers]
    if not isinstance(offers, list):
        raise ValueError("Product JSON-LD has no offers")
    return offers


def normalize_sku(value):
    if isinstance(value, str):
        return value
    if isinstance(value, int) and not isinstance(value, bool):
        return str(value)
    return None


def normalize_price(value):
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        price = value
    elif isinstance(value, str):
        try:
            price = float(value)
        except ValueError:
            return None
    else:
        return None
    return price if math.isfinite(price) else None


def normalize_seller(offer):
    seller = offer.get("seller")
    if isinstance(seller, dict) and isinstance(seller.get("name"), str):
        return seller["name"]
    return None


def normalize_offer(offer):
    if not isinstance(offer, dict):
        return {"sku": None, "price": None, "availability": None, "seller": None}
    availability = offer.get("availability")
    return {
        "sku": normalize_sku(offer.get("sku")),
        "price": normalize_price(offer.get("price")),
        "availability": availability if isinstance(availability, str) else None,
        "seller": normalize_seller(offer),
    }


def fetch(url):
    browser = launch(headless=True)
    try:
        page = browser.new_page()
        page.goto(url, wait_until="domcontentloaded", timeout=TIMEOUT_MS)
        product = wait_for_product(page)
        if product is None:
            raise ValueError("No Product JSON-LD block on the page")
        name = product.get("name")
        if not isinstance(name, str):
            raise ValueError("Product JSON-LD has no name")
        return {
            "ok": True,
            "name": name,
            "offers": [normalize_offer(offer) for offer in read_offers(product)],
        }
    finally:
        browser.close()


def main(argv):
    if len(argv) != 2:
        print(json.dumps({"ok": False, "error": "Usage: fetch_product.py <product-url>"}))
        return 1
    try:
        payload = fetch(argv[1])
    except Exception as err:  # noqa: BLE001 - every failure becomes one JSON line
        print(json.dumps({"ok": False, "error": str(err)}))
        return 1
    print(json.dumps(payload))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
