import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { readConfig } from '../src/config.mjs';

const execFileAsync = promisify(execFile);
const FETCHER_DIR = fileURLToPath(new URL('../fetcher', import.meta.url));

// The pricing helpers live in Python because the checkout driver needs them
// mid-flow. This runs their assertions through the same interpreter the
// daemon uses, so the test covers the shipped code rather than a copy.
const ASSERTIONS = `
import sys
sys.path.insert(0, ${JSON.stringify(FETCHER_DIR)})
from pricing import first_party_offer, read_price, read_total

NEW = "https://schema.org/NewCondition"
USED = "https://schema.org/UsedCondition"

def offer(seller, price, condition=None):
    out = {"seller": {"name": seller}, "price": price, "availability": "https://schema.org/InStock"}
    if condition is not None:
        out["itemCondition"] = condition
    return out

# The regression: a ceiling filter that ignores condition buys the open-box
# unit at 52.99 instead of the new unit at 75. The offer reported is the new
# one, and the ceiling is applied by the caller.
offers = [offer("Best Buy", 75, NEW), offer("Best Buy", 59.99, USED), offer("Best Buy", 52.99, USED)]
assert first_party_offer(offers, "Best Buy") == {"price": 75, "condition": "new"}, first_party_offer(offers, "Best Buy")

# A page with only used units has no new first-party offer.
assert first_party_offer([offer("Best Buy", 52.99, USED)], "Best Buy") is None

# Marketplace offers never qualify.
market = [offer("BlueProton", 549), offer("Extreme TCG", 546.5)]
assert first_party_offer(market, "Best Buy") is None

# Seller match ignores case and whitespace.
assert first_party_offer([offer("BEST BUY ", 10, NEW)], "Best Buy") == {"price": 10, "condition": "new"}

# A page that omits the condition is selling the new item.
assert first_party_offer([offer("Best Buy", 10)], "Best Buy") == {"price": 10, "condition": "new"}

# A numeric string price is accepted.
assert first_party_offer([offer("Best Buy", "12.50", NEW)], "Best Buy") == {"price": 12.5, "condition": "new"}

# A null price on a new first-party offer reports unknown rather than skipping.
assert first_party_offer([offer("Best Buy", None, NEW)], "Best Buy") == {"price": None, "condition": "new"}

# An above-ceiling first-party offer is still reported, so the caller can say
# "above your ceiling" instead of "no offer".
assert first_party_offer([offer("Best Buy", 599, NEW)], "Best Buy") == {"price": 599, "condition": "new"}

# The cart line price check reads the first dollar amount on the line.
assert read_price("$75.00") == 75.0
assert read_price("$1,299.99") == 1299.99
assert read_price("no price here") is None

# Totals: the subtotal must not be mistaken for the total.
assert read_total("Subtotal $75.00\\nStore Pickup FREE\\nEstimated Sales Tax $6.77\\nTotal $81.77") == 81.77
assert read_total("Order Total: $123.45") == 123.45
assert read_total("Estimated total\\n$99.99") == 99.99
assert read_total("Grand total $1,234.56") == 1234.56
assert read_total("nothing here") is None
assert read_total("Accessory $9.99\\nCase $19.99") == 19.99

print("pricing assertions passed")
`;

test('the python pricing helpers pass their assertions', async () => {
  const config = readConfig({});
  const { stdout } = await execFileAsync(config.pythonPath, ['-I', '-c', ASSERTIONS]);
  assert.match(stdout, /pricing assertions passed/);
});
