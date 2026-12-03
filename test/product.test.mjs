import assert from 'node:assert/strict';
import test from 'node:test';
import { isInStock, parseSnapshot, selectOffer } from '../src/product.mjs';

const URL =
  'https://www.bestbuy.com/product/pokemon-trading-card-game-30th-celebration-ultra-premium-collection-day-or-night-1-ultra-premium-collection-per-order-styles-may-vary/JJG2TL8254';
const NOW = '2026-12-03T10:00:00.000Z';
const NAME = 'Pokemon TCG: 30th Celebration Ultra-Premium Collection Day or Night';
const BEST_BUY = {
  sku: '6606082',
  price: 49.99,
  availability: 'https://schema.org/InStock',
  seller: 'Best Buy',
};
const WETHEHOBBY = {
  sku: '6571001',
  price: 469.95,
  availability: 'https://schema.org/InStock',
  seller: 'WeTheHobby',
};
const VALID = { ok: true, name: NAME, offers: [WETHEHOBBY, BEST_BUY] };

test('parseSnapshot returns a snapshot with every offer for a valid payload', () => {
  assert.deepEqual(parseSnapshot(VALID, { url: URL, now: new Date(NOW) }), {
    name: NAME,
    url: URL,
    checkedAt: NOW,
    offers: [WETHEHOBBY, BEST_BUY],
  });
});

test('parseSnapshot keeps an offer whose fields are all null', () => {
  const offer = { sku: null, price: null, availability: null, seller: null };
  const snapshot = parseSnapshot({ ...VALID, offers: [offer] }, { url: URL, now: new Date(NOW) });

  assert.deepEqual(snapshot.offers, [offer]);
});

test('parseSnapshot rejects a failed fetch with the fetcher error', () => {
  assert.throws(
    () => parseSnapshot({ ok: false, error: 'Best Buy blocked the request' }, { url: URL, now: new Date(NOW) }),
    /Best Buy blocked the request/,
  );
});

test('parseSnapshot rejects a payload with no ok flag', () => {
  const { ok, ...withoutOk } = VALID;
  assert.throws(() => parseSnapshot(withoutOk, { url: URL, now: new Date(NOW) }), /failure/);
  assert.throws(() => parseSnapshot(null, { url: URL, now: new Date(NOW) }), /failure/);
});

test('parseSnapshot rejects a name that is not a string', () => {
  assert.throws(() => parseSnapshot({ ...VALID, name: null }, { url: URL, now: new Date(NOW) }), /name/);
});

test('parseSnapshot rejects offers that are not an array', () => {
  assert.throws(() => parseSnapshot({ ...VALID, offers: null }, { url: URL, now: new Date(NOW) }), /offers/);
  assert.throws(() => parseSnapshot({ ...VALID, offers: {} }, { url: URL, now: new Date(NOW) }), /offers/);
});

test('parseSnapshot rejects an offer that is not an object', () => {
  assert.throws(() => parseSnapshot({ ...VALID, offers: [null] }, { url: URL, now: new Date(NOW) }), /offers\[0\]/);
  assert.throws(() => parseSnapshot({ ...VALID, offers: ['offer'] }, { url: URL, now: new Date(NOW) }), /offers\[0\]/);
});

test('parseSnapshot rejects a sku that is not null or a string', () => {
  assert.throws(
    () => parseSnapshot({ ...VALID, offers: [{ ...BEST_BUY, sku: 6606082 }] }, { url: URL, now: new Date(NOW) }),
    /sku/,
  );
  assert.throws(
    () => parseSnapshot({ ...VALID, offers: [{ ...BEST_BUY, sku: undefined }] }, { url: URL, now: new Date(NOW) }),
    /sku/,
  );
});

test('parseSnapshot rejects a price that is not null or a finite number', () => {
  for (const price of ['49.99', Infinity, NaN]) {
    assert.throws(
      () => parseSnapshot({ ...VALID, offers: [{ ...BEST_BUY, price }] }, { url: URL, now: new Date(NOW) }),
      /price/,
    );
  }
});

test('parseSnapshot rejects an availability that is not null or a string', () => {
  assert.throws(
    () => parseSnapshot({ ...VALID, offers: [{ ...BEST_BUY, availability: 1 }] }, { url: URL, now: new Date(NOW) }),
    /availability/,
  );
});

test('parseSnapshot rejects a seller that is not null or a string', () => {
  assert.throws(
    () => parseSnapshot({ ...VALID, offers: [{ ...BEST_BUY, seller: 1 }] }, { url: URL, now: new Date(NOW) }),
    /seller/,
  );
});

test('parseSnapshot names the offer index in the error', () => {
  assert.throws(
    () =>
      parseSnapshot(
        { ...VALID, offers: [BEST_BUY, { ...WETHEHOBBY, price: '469.95' }] },
        { url: URL, now: new Date(NOW) },
      ),
    /offers\[1\]\.price/,
  );
});

test('isInStock accepts InStock under either schema.org scheme, ignoring case', () => {
  assert.equal(isInStock({ availability: 'https://schema.org/InStock' }), true);
  assert.equal(isInStock({ availability: 'http://schema.org/InStock' }), true);
  assert.equal(isInStock({ availability: 'https://schema.org/instock' }), true);
});

test('isInStock rejects every other availability and every non-object offer', () => {
  assert.equal(isInStock({ availability: 'https://schema.org/OutOfStock' }), false);
  assert.equal(isInStock({ availability: null }), false);
  assert.equal(isInStock(null), false);
  assert.equal(isInStock('https://schema.org/InStock'), false);
});

test('selectOffer picks the Best Buy offer and ignores marketplace sellers', () => {
  assert.deepEqual(selectOffer([WETHEHOBBY, BEST_BUY], { seller: 'Best Buy', maxPrice: null }), BEST_BUY);
});

test('selectOffer does not pick a cheaper marketplace offer over Best Buy', () => {
  const cheaperMarketplace = { ...WETHEHOBBY, price: 10 };
  assert.deepEqual(
    selectOffer([cheaperMarketplace, BEST_BUY], { seller: 'Best Buy', maxPrice: null }),
    BEST_BUY,
  );
});

test('selectOffer matches the seller name case-insensitively', () => {
  const lower = { ...BEST_BUY, seller: 'best buy' };
  assert.deepEqual(selectOffer([WETHEHOBBY, lower], { seller: 'Best Buy', maxPrice: null }), lower);
  assert.deepEqual(selectOffer([BEST_BUY], { seller: 'BEST BUY', maxPrice: null }), BEST_BUY);
});

test('selectOffer returns null when every offer is a marketplace seller', () => {
  assert.equal(
    selectOffer([WETHEHOBBY, { ...WETHEHOBBY, seller: 'BlueProton' }], {
      seller: 'Best Buy',
      maxPrice: null,
    }),
    null,
  );
});

test('selectOffer returns null for an empty offers list', () => {
  assert.equal(selectOffer([], { seller: 'Best Buy', maxPrice: null }), null);
});

test('selectOffer accepts a price at the ceiling', () => {
  assert.deepEqual(selectOffer([BEST_BUY], { seller: 'Best Buy', maxPrice: 49.99 }), BEST_BUY);
});

test('selectOffer rejects a price above the ceiling', () => {
  assert.equal(selectOffer([BEST_BUY], { seller: 'Best Buy', maxPrice: 49.98 }), null);
});

test('selectOffer rejects a null price when a ceiling is set', () => {
  const offer = { ...BEST_BUY, price: null };
  assert.equal(selectOffer([offer], { seller: 'Best Buy', maxPrice: 100 }), null);
});

test('selectOffer accepts a null price when no ceiling is set', () => {
  const offer = { ...BEST_BUY, price: null };
  assert.deepEqual(selectOffer([offer], { seller: 'Best Buy', maxPrice: null }), offer);
});

test('selectOffer returns the first qualifying offer', () => {
  const first = { ...BEST_BUY, sku: 'first' };
  const second = { ...BEST_BUY, sku: 'second' };
  assert.deepEqual(selectOffer([first, second], { seller: 'Best Buy', maxPrice: null }), first);
});

test('selectOffer skips a seller match above the ceiling and keeps looking', () => {
  const above = { ...BEST_BUY, price: 100 };
  const below = { ...BEST_BUY, price: 40 };
  assert.deepEqual(selectOffer([above, below], { seller: 'Best Buy', maxPrice: 50 }), below);
});
