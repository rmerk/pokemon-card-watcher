#!/usr/bin/env python3
"""Prove the checkout driver places an order and reads the confirmation.

A real purchase needs a card this driver must never type, so the last step is
proven against a local storefront it can own. Everything runs through the real
daemon, the real browser, and the real checkout code; only the retailer is
fake. The fixture adapter refuses any host but localhost.

Run: npm run prove
"""

import json
import os
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DAEMON = os.path.join(ROOT, "fetcher", "daemon.py")

CART = {"items": 0}
ORDERS = []
INCOMPLETE = "--incomplete" in sys.argv


def product_page(count):
    badge = f'<span data-testid="cart-count">{count}</span>' if count else ""
    return f"""<!doctype html><html><head><title>Fixture store</title>
<script type="application/ld+json">
{{"@context": "https://schema.org", "@type": "Product", "name": "Fixture Widget",
 "sku": "FIX-1", "offers": [{{"@type": "Offer", "price": "75.00",
   "itemCondition": "https://schema.org/NewCondition",
   "availability": "https://schema.org/InStock",
   "seller": {{"@type": "Organization", "name": "Best Buy"}}}}]}}
</script></head><body>
<header>Cart {badge}</header>
<h1>Fixture Widget</h1><p>$75.00</p>
<form method="get" action="/add"><button type="submit">Add to cart</button></form>
</body></html>"""


CART_PAGE = """<!doctype html><html><head><title>Cart</title></head><body>
<h1>Cart</h1>
<div><span data-testid="cart-item__price">$75.00</span> Fixture Widget</div>
<p>Subtotal $75.00</p><p>Total $75.00</p>
<form method="get" action="/checkout"><button type="submit">Checkout</button></form>
</body></html>"""

CHECKOUT_PAGE = """<!doctype html><html><head><title>Checkout</title></head><body>
<h1>Checkout</h1><p>Total: $75.00</p>
<label><input type="radio" name="payment" checked> Visa ending in 4242</label>
<form method="get" action="/place"><button type="submit">Place order</button></form>
</body></html>"""

# The same checkout with no contact details and no payment method: the driver
# must stop and place nothing, even though Place order is right there.
INCOMPLETE_CHECKOUT_PAGE = """<!doctype html><html><head><title>Checkout</title></head><body>
<h1>Checkout</h1><p>Total: $75.00</p>
<input type="email" name="contactEmailAddress">
<input type="tel" name="contactPhoneNumber">
<form method="get" action="/place"><button type="submit">Place order</button></form>
</body></html>"""

# The confirmation arrives five seconds late, like a real retailer under load.
# A driver that reads the page after a fixed short wait fails this proof.
PLACED_PAGE = """<!doctype html><html><head><title>Order placed</title></head><body>
<h1>Processing your order...</h1><p>Total $75.00</p>
<script>
setTimeout(() => {
  document.body.innerHTML =
    '<h1>Thank you!</h1><p>Your order number is FIX-4242.</p><p>Total $75.00</p>';
}, 5000);
</script>
</body></html>"""


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/add":
            CART["items"] += 1
            self.redirect("/product")
        elif path == "/checkout":
            self.send(200, INCOMPLETE_CHECKOUT_PAGE if INCOMPLETE else CHECKOUT_PAGE)
        elif path == "/place":
            ORDERS.append(time.time())
            self.send(200, PLACED_PAGE)
        elif path == "/cart":
            self.send(200, CART_PAGE)
        else:
            self.send(200, product_page(CART["items"]))

    def redirect(self, to):
        self.send_response(302)
        self.send_header("Location", to)
        self.end_headers()

    def send(self, code, body):
        data = body.encode()
        self.send_response(code)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def main():
    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    port = server.server_address[1]
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{port}"

    watch = {
        "id": "fixture-checkout",
        "label": "Fixture checkout",
        "retailer": "fixture",
        "url": base + "/product",
        "seller": "Best Buy",
        "maxPrice": 75,
    }
    intent = {
        "quantity": 1,
        "maxTotal": 90,
        "completeWithoutMe": True,
        "authorization": "I authorize this purchase",
    }

    proc = subprocess.Popen(
        [sys.executable, "-I", DAEMON],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
        cwd=ROOT,
    )
    try:
        request = {"id": "r1", "op": "checkout", "intent": intent, "watch": watch}
        proc.stdin.write(json.dumps(request) + "\n")
        proc.stdin.flush()

        deadline = time.time() + 180
        while time.time() < deadline:
            line = proc.stdout.readline()
            if not line:
                break
            reply = json.loads(line)
            if reply.get("id") != "r1":
                continue
            print(json.dumps(reply, indent=2))
            result = reply.get("result") or {}
            placed = bool(ORDERS)
            print(f"orders placed: {len(ORDERS)}")
            if INCOMPLETE:
                ok = result.get("status") == "NEEDS_DETAILS" and not placed
                print(
                    "PROVEN: an incomplete checkout stopped with NEEDS_DETAILS and placed nothing"
                    if ok
                    else f"NOT PROVEN: status={result.get('status')} orders={len(ORDERS)}"
                )
                return 0 if ok else 1
            if result.get("status") == "COMPLETED" and placed:
                print("PROVEN: the driver clicked Place order and read the confirmation")
                return 0
            print(f"NOT PROVEN: status={result.get('status')} orders={len(ORDERS)}")
            return 1
        print("NOT PROVEN: no reply from the daemon")
        return 1
    finally:
        try:
            proc.stdin.write(json.dumps({"id": "r9", "op": "quit"}) + "\n")
            proc.stdin.flush()
        except Exception:
            pass
        try:
            proc.wait(timeout=30)
        except subprocess.TimeoutExpired:
            proc.kill()
        server.shutdown()


if __name__ == "__main__":
    sys.exit(main())
