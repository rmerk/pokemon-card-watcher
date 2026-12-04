"""Read the availability label a product page shows a customer.

The status endpoint is the preferred signal because it is small and exact, but
Pokemon Center answers it with a DataDome challenge while still serving the
page. The label is the fallback, and it is the text a person reads, so the
matching is explicit and ordered: "unavailable" contains "available", and a
page that says "Sold Out" must never read as in stock.
"""

IN_STOCK = "IN_STOCK"
OUT_OF_STOCK = "OUT_OF_STOCK"
UNAVAILABLE = "UNAVAILABLE"

# Checked in order. The first label found wins.
LABELS = [
    ("add to cart", IN_STOCK),
    ("add to bag", IN_STOCK),
    ("sold out", OUT_OF_STOCK),
    ("out of stock", OUT_OF_STOCK),
    ("unavailable", UNAVAILABLE),
    ("coming soon", UNAVAILABLE),
]


def page_availability(text):
    """The availability and the label that produced it, or (None, None)."""
    lowered = (text or "").lower()
    for label, availability in LABELS:
        if label in lowered:
            return availability, label
    return None, None
