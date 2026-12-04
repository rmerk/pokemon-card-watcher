"""Pure pricing helpers, kept apart from the browser so they can be tested.

Best Buy lists open-box units as separate offers from the same seller. A
ceiling filter that ignores the condition can therefore satisfy "at or below
$52.99" by buying a used unit. These helpers make the condition part of the
qualification, not an afterthought.
"""

import re

NEW_CONDITION = "newcondition"

PRICE = re.compile(r"\$\s?([\d,]+\.\d{2})")

# "Subtotal" ends with "total", so a naive pattern reads the subtotal as the
# order total. The lookbehind keeps them apart.
TOTAL_LABELS = re.compile(
    r"(?<!sub)(?:order total|estimated total|grand total|total)[^\n$]{0,40}\$\s?([\d,]+\.\d{2})",
    re.IGNORECASE,
)


def _seller_name(offer):
    seller = offer.get("seller")
    if isinstance(seller, dict):
        seller = seller.get("name")
    return seller if isinstance(seller, str) else None


def _price_of(offer):
    price = offer.get("price")
    if isinstance(price, bool):
        return None
    if isinstance(price, str):
        try:
            price = float(price)
        except ValueError:
            return None
    if not isinstance(price, (int, float)):
        return None
    return price


def _is_new(offer):
    condition = offer.get("itemCondition")
    if not isinstance(condition, str):
        return True  # a page that omits the condition is selling the new item
    return condition.rsplit("/", 1)[-1].strip().lower() == NEW_CONDITION


def first_party_offer(offers, seller):
    """The first new first-party offer, or None.

    The price ceiling is not applied here on purpose. This reports what the
    retailer is actually asking, so the caller can tell "no first-party offer"
    apart from "first-party offer above your ceiling". One place owns the
    ceiling rule: the buyability check on the Node side.
    """
    wanted = (seller or "").strip().lower()
    for offer in offers or []:
        if not isinstance(offer, dict):
            continue
        name = _seller_name(offer)
        if not isinstance(name, str) or name.strip().lower() != wanted:
            continue
        if not _is_new(offer):
            continue
        return {"price": _price_of(offer), "condition": "new"}
    return None


def read_price(text):
    """The first dollar amount in text, or None when it shows none."""
    match = PRICE.search(text)
    return float(match[1].replace(",", "")) if match else None


def read_total(text):
    """The order total the page shows, or None when it shows none."""
    match = TOTAL_LABELS.search(text)
    if match is not None:
        return float(match[1].replace(",", ""))
    prices = [float(m.replace(",", "")) for m in PRICE.findall(text)]
    return max(prices) if prices else None
