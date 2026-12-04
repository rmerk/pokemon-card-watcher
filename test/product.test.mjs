import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AVAILABILITY,
  isBlind,
  isBuyable,
  parseObservation,
  transition,
} from '../src/product.mjs';

const ID = 'bb-etb';

function observation(overrides = {}) {
  return {
    id: ID,
    label: '30th ETB (Best Buy)',
    retailer: 'bestbuy',
    url: 'https://www.bestbuy.com/product/example/6685559',
    availability: AVAILABILITY.IN_STOCK,
    display: 'Add to Cart',
    evidence: 'buttonState=ADD_TO_CART',
    price: 49.99,
    name: 'Pokemon TCG: 30th Celebration Elite Trainer Box',
    seller: 'Best Buy',
    maxPrice: 49.99,
    checkedAt: '2026-12-04T10:00:00Z',
    latencyMs: 170,
    cached: false,
    ...overrides,
  };
}

test('parseObservation keeps the fields the poller reads', () => {
  const parsed = parseObservation(observation(), { id: ID });
  assert.equal(parsed.availability, AVAILABILITY.IN_STOCK);
  assert.equal(parsed.price, 49.99);
  assert.equal(parsed.label, '30th ETB (Best Buy)');
  assert.equal(parsed.cached, false);
});

test('parseObservation rejects an observation for a different watch', () => {
  assert.throws(() => parseObservation(observation(), { id: 'other' }), /carries id/);
});

test('parseObservation rejects an unknown availability', () => {
  assert.throws(
    () => parseObservation(observation({ availability: 'MAYBE' }), { id: ID }),
    /unknown availability/,
  );
});

test('parseObservation rejects a price that is not null or finite', () => {
  for (const price of ['49.99', Infinity, NaN]) {
    assert.throws(() => parseObservation(observation({ price }), { id: ID }), /price/);
  }
});

test('parseObservation treats a missing price as null', () => {
  const { price, ...withoutPrice } = observation();
  assert.equal(parseObservation(withoutPrice, { id: ID }).price, null);
});

test('isBuyable accepts an in-stock first-party offer at the ceiling', () => {
  assert.equal(isBuyable(observation()), true);
});

test('isBuyable accepts an in-stock offer below the ceiling', () => {
  assert.equal(isBuyable(observation({ price: 44.99 })), true);
});

test('isBuyable rejects a first-party offer above the ceiling', () => {
  assert.equal(isBuyable(observation({ price: 50 })), false);
});

// The regression this model exists for: Best Buy's JSON-LD said InStock for
// the Elite Trainer Box while the buy box said In-Store Only.
test('isBuyable rejects in-store-only stock even at a good price', () => {
  assert.equal(isBuyable(observation({ availability: AVAILABILITY.IN_STORE_ONLY })), false);
});

// A marketplace-only page reports an active Add to Cart from a reseller. With
// no first-party offer the price is unknown, and buying would pay a scalper.
test('isBuyable rejects an in-stock state with no first-party price', () => {
  assert.equal(isBuyable(observation({ price: null })), false);
});

test('isBuyable rejects a zero price', () => {
  assert.equal(isBuyable(observation({ price: 0 })), false);
});

test('isBuyable rejects every non-purchasable state', () => {
  for (const availability of [
    AVAILABILITY.OUT_OF_STOCK,
    AVAILABILITY.QUEUED,
    AVAILABILITY.UNAVAILABLE,
    AVAILABILITY.CHALLENGE,
    AVAILABILITY.UNKNOWN,
    AVAILABILITY.ERROR,
  ]) {
    assert.equal(isBuyable(observation({ availability })), false, availability);
  }
});

test('isBlind covers only the states where the page was not readable', () => {
  assert.equal(isBlind(observation({ availability: AVAILABILITY.CHALLENGE })), true);
  assert.equal(isBlind(observation({ availability: AVAILABILITY.ERROR })), true);
  assert.equal(isBlind(observation({ availability: AVAILABILITY.UNKNOWN })), true);
  assert.equal(isBlind(observation({ availability: AVAILABILITY.OUT_OF_STOCK })), false);
  assert.equal(isBlind(observation({ availability: AVAILABILITY.IN_STOCK })), false);
});

test('transition seeds an unseen watch', () => {
  assert.equal(transition(undefined, observation()), 'seeded');
  assert.equal(transition(null, observation()), 'seeded');
});

test('transition reports the buyable edge once', () => {
  const before = observation({ availability: AVAILABILITY.OUT_OF_STOCK, price: 49.99 });
  const after = observation({ availability: AVAILABILITY.IN_STOCK });
  assert.equal(transition(before, after), 'became_buyable');
});

test('transition reports losing buyability', () => {
  const before = observation();
  const after = observation({ availability: AVAILABILITY.OUT_OF_STOCK });
  assert.equal(transition(before, after), 'stopped_being_buyable');
});

test('transition does not report an edge when the ceiling excludes both', () => {
  const before = observation({ availability: AVAILABILITY.OUT_OF_STOCK, price: 600 });
  const after = observation({ availability: AVAILABILITY.IN_STOCK, price: 600 });
  assert.equal(transition(before, after), 'availability_changed');
});

test('transition ignores a blind state flipping back to out of stock', () => {
  const blind = observation({ availability: AVAILABILITY.CHALLENGE });
  const out = observation({ availability: AVAILABILITY.OUT_OF_STOCK });
  assert.equal(transition(blind, out), 'availability_changed');
});

test('transition reports a plain availability change and a price change', () => {
  const out = observation({ availability: AVAILABILITY.OUT_OF_STOCK });
  const unavailable = observation({ availability: AVAILABILITY.UNAVAILABLE });
  assert.equal(transition(out, unavailable), 'availability_changed');

  const cheaper = observation({ price: 44.99 });
  assert.equal(transition(observation(), cheaper), 'price_changed');
});

test('transition reports unchanged for a repeated observation', () => {
  assert.equal(transition(observation(), observation()), 'unchanged');
});
