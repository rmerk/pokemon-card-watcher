import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AUTHORIZATION_PHRASE,
  describeIntent,
  IntentError,
  MAX_QUANTITY,
  parseIntent,
} from '../src/intent.mjs';

const WATCHLIST = [
  {
    id: 'pc-upc-day',
    label: '30th UPC Day (Pokemon Center)',
    retailer: 'pokemoncenter',
    url: 'https://www.pokemoncenter.com/product/10-10448-121',
    seller: 'Pokémon Center',
    maxPrice: 179.99,
  },
  {
    id: 'bb-no-ceiling',
    label: 'No ceiling',
    retailer: 'bestbuy',
    url: 'https://www.bestbuy.com/product/x/1',
    sku: '1',
    seller: 'Best Buy',
    maxPrice: null,
  },
];

const NOW = new Date('2026-12-04T12:00:00Z');
const LATER = '2026-12-05T00:00:00Z';

function raw(overrides = {}) {
  return {
    watchId: 'pc-upc-day',
    quantity: 1,
    maxTotal: 195,
    armedUntil: LATER,
    completeWithoutMe: false,
    authorization: AUTHORIZATION_PHRASE,
    ...overrides,
  };
}

function parse(overrides = {}) {
  return parseIntent(raw(overrides), { watchlist: WATCHLIST, now: NOW });
}

test('parseIntent accepts a complete intent and attaches its watch', () => {
  const intent = parse();
  assert.equal(intent.watchId, 'pc-upc-day');
  assert.equal(intent.watch.label, '30th UPC Day (Pokemon Center)');
  assert.equal(intent.quantity, 1);
  assert.equal(intent.maxTotal, 195);
  assert.equal(intent.completeWithoutMe, false);
  assert.equal(intent.armedUntil, '2026-12-05T00:00:00.000Z');
});

test('parseIntent refuses an intent without the authorization phrase', () => {
  for (const authorization of [undefined, '', 'yes', 'I authorize', 42]) {
    assert.throws(() => parse({ authorization }), IntentError);
  }
});

test('parseIntent refuses an unknown watch', () => {
  assert.throws(() => parse({ watchId: 'nope' }), /not in the watch list/);
  assert.throws(() => parse({ watchId: '' }), /watchId/);
});

test('parseIntent refuses a quantity outside one to the cap', () => {
  for (const quantity of [0, -1, MAX_QUANTITY + 1, 1.5, '1']) {
    assert.throws(() => parse({ quantity, maxTotal: 5000 }), /quantity/);
  }
  assert.equal(parse({ quantity: MAX_QUANTITY, maxTotal: 5000 }).quantity, MAX_QUANTITY);
});

test('parseIntent defaults the quantity to one', () => {
  assert.equal(parse({ quantity: undefined }).quantity, 1);
});

test('parseIntent refuses a maxTotal that cannot cover the ceiling', () => {
  // 179.99 times 1 is the floor.
  assert.throws(() => parse({ maxTotal: 179 }), /cannot cover/);
  assert.equal(parse({ maxTotal: 179.99 }).maxTotal, 179.99);
});

test('parseIntent scales the floor with the quantity', () => {
  assert.throws(() => parse({ quantity: 2, maxTotal: 300 }), /cannot cover/);
  assert.equal(parse({ quantity: 2, maxTotal: 360 }).maxTotal, 360);
});

test('parseIntent refuses a bad maxTotal', () => {
  for (const maxTotal of [0, -1, '195', Infinity, NaN, undefined]) {
    assert.throws(() => parse({ maxTotal }), /maxTotal/);
  }
});

test('parseIntent refuses an intent whose window has closed', () => {
  assert.throws(() => parse({ armedUntil: '2026-12-03T00:00:00Z' }), /in the past/);
  assert.throws(() => parse({ armedUntil: 'not a date' }), /ISO 8601/);
  assert.throws(() => parse({ armedUntil: undefined }), /ISO 8601/);
});

test('parseIntent refuses a non-boolean completion flag', () => {
  assert.throws(() => parse({ completeWithoutMe: 'yes' }), /true or false/);
});

test('parseIntent imposes no ceiling floor for a watch with no price cap', () => {
  const intent = parseIntent(raw({ watchId: 'bb-no-ceiling', maxTotal: 1 }), {
    watchlist: WATCHLIST,
    now: NOW,
  });
  assert.equal(intent.maxTotal, 1);
});

test('parseIntent refuses a value that is not an object', () => {
  for (const value of [null, [], 'intent', 42]) {
    assert.throws(() => parseIntent(value, { watchlist: WATCHLIST, now: NOW }), IntentError);
  }
});

test('describeIntent states the ceiling, the window, and the completion mode', () => {
  const stopping = describeIntent(parse());
  assert.match(stopping, /quantity 1/);
  assert.match(stopping, /\$195/);
  assert.match(stopping, /will stop at payment/);

  const completing = describeIntent(parse({ completeWithoutMe: true }));
  assert.match(completing, /will place the order/);
});
