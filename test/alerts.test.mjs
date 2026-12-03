import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildWaitArgs,
  createSeenSet,
  matchesQuery,
  parseAlert,
  parseWaitResponse,
  sanitizeTitle,
  withinMarkup,
} from '../src/alerts.mjs';

const VALID = {
  id: 'drop-a',
  detectedAt: '2026-12-01T10:00:00.000Z',
  retailer: 'target',
  kind: 'restock',
  title: 'Pitch Black Elite Trainer Box',
  productUrl: 'https://example.com/pitch-black',
  confidence: 'high',
  endedAt: null,
  price: 59.99,
  msrp: 49.99,
  markupPct: 20,
};

test('parseAlert keeps a valid row', () => {
  assert.deepEqual(parseAlert(VALID), VALID);
});

test('parseAlert blanks an unknown or missing retailer without dropping the row', () => {
  assert.equal(parseAlert({ ...VALID, retailer: 'walmart-ca' }).retailer, '');
  assert.equal(parseAlert({ ...VALID, retailer: undefined }).retailer, '');
  assert.equal(parseAlert({ ...VALID, retailer: 'target' }).retailer, 'target');
});

test('matchesQuery treats an empty query as a match and otherwise searches the title', () => {
  const alert = parseAlert(VALID);
  assert.equal(matchesQuery(alert, ''), true);
  assert.equal(matchesQuery(alert, '   '), true);
  assert.equal(matchesQuery(alert, 'pitch black'), true);
  assert.equal(matchesQuery(alert, '  BLACK  '), true);
  assert.equal(matchesQuery(alert, 'prismatic'), false);
});

test('withinMarkup keeps unknown and at-or-below-markup rows', () => {
  assert.equal(withinMarkup({ markupPct: null }, 10), true);
  assert.equal(withinMarkup({ markupPct: 10 }, 10), true);
  assert.equal(withinMarkup({ markupPct: 9.5 }, 10), true);
  assert.equal(withinMarkup({ markupPct: -5 }, 10), true);
  assert.equal(withinMarkup({ markupPct: 10.1 }, 10), false);
});

test('parseAlert skips rows without a usable id', () => {
  assert.equal(parseAlert({ ...VALID, id: '' }), null);
  assert.equal(parseAlert({ ...VALID, id: '   ' }), null);
  assert.equal(parseAlert({ ...VALID, id: undefined }), null);
});

test('parseAlert skips a row with an unparseable detectedAt', () => {
  assert.equal(parseAlert({ ...VALID, detectedAt: 'not a date' }), null);
  assert.equal(parseAlert({ ...VALID, detectedAt: undefined }), null);
});

test('parseAlert treats an unknown confidence as unverified', () => {
  assert.equal(parseAlert({ ...VALID, confidence: 'medium' }).confidence, 'low');
});

test('parseAlert keeps only finite numeric prices', () => {
  const alert = parseAlert({ ...VALID, price: '59.99', msrp: Infinity, markupPct: null });
  assert.equal(alert.price, null);
  assert.equal(alert.msrp, null);
  assert.equal(alert.markupPct, null);
});

test('sanitizeTitle strips control characters and caps length', () => {
  const dirty = `\u0000Pitch\u001b[31m Black\n\nETB\t${'x'.repeat(400)}`;
  const clean = sanitizeTitle(dirty);
  assert.ok(!/\p{Cc}/u.test(clean));
  assert.equal(clean.length, 300);
  assert.ok(clean.startsWith('Pitch [31m Black ETB x'));
});

test('parseWaitResponse decodes the payload and counts skipped rows', () => {
  const result = parseWaitResponse({
    alerts: [VALID, { ...VALID, id: 'drop-b' }, { id: '', detectedAt: VALID.detectedAt }, null],
    cursor: 7,
    timedOut: true,
  });
  assert.equal(result.alerts.length, 2);
  assert.equal(result.alerts[1].id, 'drop-b');
  assert.equal(result.cursor, 7);
  assert.equal(result.timedOut, true);
  assert.equal(result.skipped, 2);
});

test('parseWaitResponse rejects a non-integer cursor', () => {
  assert.equal(parseWaitResponse({ alerts: [], cursor: '7' }).cursor, null);
});

test('createSeenSet evicts the oldest id past the limit', () => {
  const seen = createSeenSet(2);
  seen.add('a');
  seen.add('b');
  seen.add('c');
  assert.equal(seen.has('a'), false);
  assert.equal(seen.has('b'), true);
  assert.equal(seen.has('c'), true);
});

test('buildWaitArgs sends only the args the API accepts', () => {
  const config = {
    query: '',
    retailer: null,
    maxMarkupPct: 10,
    minConfidence: 'high',
    kind: 'restock',
    timeoutSec: 20,
  };

  assert.deepEqual(buildWaitArgs(config, null), {
    timeoutSec: 20,
    maxMarkupPct: 10,
    minConfidence: 'high',
    kind: 'restock',
  });

  assert.deepEqual(buildWaitArgs({ ...config, query: 'Pitch Black', retailer: 'target' }, 7), {
    cursor: 7,
    timeoutSec: 20,
    query: 'Pitch Black',
    retailer: 'target',
    maxMarkupPct: 10,
    minConfidence: 'high',
    kind: 'restock',
  });
});

test('buildWaitArgs omits a non-finite maxMarkupPct', () => {
  const args = buildWaitArgs(
    {
      query: '',
      retailer: null,
      maxMarkupPct: NaN,
      minConfidence: 'high',
      kind: 'restock',
      timeoutSec: 20,
    },
    undefined,
  );
  assert.equal('maxMarkupPct' in args, false);
  assert.equal('cursor' in args, false);
});
