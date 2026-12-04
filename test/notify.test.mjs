import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatChange,
  formatLead,
  formatSearchMatch,
  makeNotifier,
  makeSearchNotifier,
} from '../src/notify.mjs';
import { AVAILABILITY } from '../src/product.mjs';

const URL = 'https://www.pokemoncenter.com/product/10-10448-121';

function observation(overrides = {}) {
  return {
    id: 'pc-upc-day',
    label: '30th UPC Day (Pokemon Center)',
    retailer: 'pokemoncenter',
    url: URL,
    availability: AVAILABILITY.IN_STOCK,
    display: 'AVAILABLE',
    evidence: '_availability.state=AVAILABLE',
    price: 179.99,
    name: 'Pokemon TCG: 30th Celebration Ultra-Premium Collection',
    seller: 'Pokémon Center',
    maxPrice: 179.99,
    checkedAt: '2026-12-04T10:00:00Z',
    latencyMs: 210,
    cached: false,
    ...overrides,
  };
}

test('formatChange prints one line with the kind, label, price, availability, and url', () => {
  const line = formatChange({ next: observation(), kind: 'live' });
  assert.equal(line.includes('\n'), false);
  assert.match(line, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/);
  assert.match(line, /\bLIVE\b/);
  assert.match(line, /30th UPC Day \(Pokemon Center\)/);
  assert.match(line, /\$179\.99/);
  assert.match(line, /IN_STOCK/);
  assert.match(line, /_availability\.state=AVAILABLE/);
  assert.match(line, /pokemoncenter\.com/);
});

test('formatChange names a non-buyable change as gone', () => {
  const line = formatChange({
    next: observation({ availability: AVAILABILITY.OUT_OF_STOCK }),
    kind: 'gone',
  });
  assert.match(line, /\bgone\b/);
  assert.match(line, /OUT_OF_STOCK/);
});

test('formatChange says price unknown when there is no first-party price', () => {
  const line = formatChange({ next: observation({ price: null }), kind: 'changed' });
  assert.match(line, /price unknown/);
});

test('formatChange marks an unreadable state', () => {
  const line = formatChange({
    next: observation({ availability: AVAILABILITY.CHALLENGE, price: null }),
    kind: 'blind',
  });
  assert.match(line, /unreadable/);
  assert.match(line, /CHALLENGE/);
});

test('formatChange keeps a product label with a newline on one line', () => {
  const line = formatChange({ next: observation({ label: 'two\nlines' }), kind: 'live' });
  assert.equal(line.includes('\n'), false);
  assert.match(line, /two lines/);
});

test('formatLead prints the check time, keyword, preview, and url', () => {
  const line = formatLead({
    checkedAt: '2026-12-04T10:00:00Z',
    keyword: 'costco',
    post: { text: 'Costco 30th Celebration UPC 2-Pack Bundle', url: 'https://nitter.example/status/1' },
  });
  assert.match(line, /\blead\b/);
  assert.match(line, /costco/);
  assert.match(line, /Costco 30th Celebration UPC 2-Pack Bundle/);
  assert.match(line, /nitter\.example/);
});

test('makeNotifier logs the change and does not call osascript when disabled', () => {
  const logged = [];
  const notify = makeNotifier({ macNotify: false, log: (message) => logged.push(message) });
  notify({ previous: undefined, next: observation(), kind: 'live' });
  assert.equal(logged.length, 1);
  assert.match(logged[0], /\bLIVE\b/);
});

const SEARCH_ENTRY = { label: 'Costco 30th Celebration' };
const SEARCH_PRODUCT = {
  title: 'Pokemon TCG 30th Celebration Ultra-Premium Collection',
  price: 179.99,
  url: 'https://www.costco.com/pokemon-tcg-30th-celebration.product.100123.html',
};

test('formatSearchMatch prints one line with the local time, found, label, price, title, and url', () => {
  const line = formatSearchMatch({
    checkedAt: '2026-12-04T10:00:00.000Z',
    entry: SEARCH_ENTRY,
    product: SEARCH_PRODUCT,
  });

  assert.equal(line.includes('\n'), false);
  assert.match(
    line,
    /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}  found  Costco 30th Celebration  \$179\.99  Pokemon TCG 30th Celebration Ultra-Premium Collection  https:\/\/www\.costco\.com\/pokemon-tcg-30th-celebration\.product\.100123\.html$/,
  );
});

test('formatSearchMatch prints price unknown when the product has no price', () => {
  const line = formatSearchMatch({
    checkedAt: '2026-12-04T10:00:00.000Z',
    entry: SEARCH_ENTRY,
    product: { ...SEARCH_PRODUCT, price: null },
  });

  assert.ok(line.includes('  price unknown  '), line);
});

test('formatSearchMatch keeps a title with a newline on one line', () => {
  const line = formatSearchMatch({
    checkedAt: '2026-12-04T10:00:00.000Z',
    entry: SEARCH_ENTRY,
    product: { ...SEARCH_PRODUCT, title: 'Box\nline two' },
  });

  assert.equal(line.includes('\n'), false);
  assert.ok(line.includes('Box line two'), line);
});

test('makeSearchNotifier logs the match line and stays quiet off macOS', () => {
  const lines = [];
  const notify = makeSearchNotifier({ macNotify: false, log: (line) => lines.push(line) });

  notify({
    checkedAt: '2026-12-04T10:00:00.000Z',
    entry: SEARCH_ENTRY,
    product: SEARCH_PRODUCT,
  });

  assert.equal(lines.length, 1);
  assert.match(lines[0], /  found  Costco 30th Celebration  \$179\.99  Pokemon TCG 30th/);
});
