import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { readConfig } from '../src/config.mjs';

const execFileAsync = promisify(execFile);
const FETCHER_DIR = fileURLToPath(new URL('../fetcher', import.meta.url));

// The label reader runs inside the daemon, so its assertions run through the
// same interpreter the daemon uses rather than a copy of the logic.
const ASSERTIONS = `
import sys
sys.path.insert(0, ${JSON.stringify(FETCHER_DIR)})
from labels import page_availability

# "unavailable" contains "available", so a naive match would call a dead
# listing in stock. The order of the labels is what prevents that.
assert page_availability("$179.99 UNAVAILABLE") == ("UNAVAILABLE", "unavailable")
assert page_availability("Sold Out") == ("OUT_OF_STOCK", "sold out")
assert page_availability("Out of stock") == ("OUT_OF_STOCK", "out of stock")
assert page_availability("Add to Cart") == ("IN_STOCK", "add to cart")
assert page_availability("Add to Bag") == ("IN_STOCK", "add to bag")
assert page_availability("Coming Soon") == ("UNAVAILABLE", "coming soon")

# A page that offers the button outranks any stale label further down.
assert page_availability("Sold Out ... Add to Cart") == ("IN_STOCK", "add to cart")

# Case does not matter, and no label means no opinion.
assert page_availability("SOLD OUT") == ("OUT_OF_STOCK", "sold out")
assert page_availability("Pokemon Center") == (None, None)
assert page_availability("") == (None, None)
assert page_availability(None) == (None, None)

print("label assertions passed")
`;

test('the python label reader passes its assertions', async () => {
  const config = readConfig({});
  const { stdout } = await execFileAsync(config.pythonPath, ['-I', '-c', ASSERTIONS]);
  assert.match(stdout, /label assertions passed/);
});
