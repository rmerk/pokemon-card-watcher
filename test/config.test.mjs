import assert from 'node:assert/strict';
import test from 'node:test';
import { readConfig } from '../src/config.mjs';

test('readConfig returns the documented defaults', () => {
  assert.deepEqual(readConfig({}), {
    query: '',
    retailer: null,
    maxMarkupPct: 10,
    minConfidence: 'high',
    kind: 'restock',
    timeoutSec: 20,
    macNotify: process.platform === 'darwin',
    statePath: '.state/watch.json',
    sinceHours: 24,
    limit: 25,
  });
});

test('readConfig rejects an unknown retailer and names the variable', () => {
  assert.throws(() => readConfig({ POKE_RETAILER: 'walmart-ca' }), /POKE_RETAILER/);
});

test('readConfig rejects out-of-range timeouts', () => {
  assert.throws(() => readConfig({ POKE_TIMEOUT_SEC: '0' }), /POKE_TIMEOUT_SEC/);
  assert.throws(() => readConfig({ POKE_TIMEOUT_SEC: '46' }), /POKE_TIMEOUT_SEC/);
  assert.throws(() => readConfig({ POKE_TIMEOUT_SEC: '2.5' }), /POKE_TIMEOUT_SEC/);
});

test('readConfig disables macOS notifications with POKE_MAC_NOTIFY=0', () => {
  assert.equal(readConfig({ POKE_MAC_NOTIFY: '0' }).macNotify, false);
});

test('readConfig enforces the API limits for markup and query length', () => {
  assert.throws(() => readConfig({ POKE_MAX_MARKUP_PCT: '1001' }), /POKE_MAX_MARKUP_PCT/);
  assert.throws(() => readConfig({ POKE_QUERY: 'x'.repeat(121) }), /POKE_QUERY/);
});

test('readConfig accepts only integer markup percentages in the API range', () => {
  assert.throws(() => readConfig({ POKE_MAX_MARKUP_PCT: '10.5' }), /POKE_MAX_MARKUP_PCT/);
  assert.throws(() => readConfig({ POKE_MAX_MARKUP_PCT: '1001' }), /POKE_MAX_MARKUP_PCT/);
  assert.equal(readConfig({ POKE_MAX_MARKUP_PCT: '-5' }).maxMarkupPct, -5);
  assert.equal(readConfig({ POKE_MAX_MARKUP_PCT: '0' }).maxMarkupPct, 0);
});

test('readConfig reads filters and limits', () => {
  const config = readConfig({
    POKE_QUERY: ' Prismatic Evolutions ',
    POKE_RETAILER: 'Target',
    POKE_MAX_MARKUP_PCT: '15',
    POKE_MIN_CONFIDENCE: 'low',
    POKE_KIND: 'any',
    POKE_TIMEOUT_SEC: '45',
    POKE_STATE_PATH: '/tmp/state.json',
    POKE_SINCE_HOURS: '48',
    POKE_LIMIT: '100',
  });
  assert.equal(config.query, 'Prismatic Evolutions');
  assert.equal(config.retailer, 'target');
  assert.equal(config.maxMarkupPct, 15);
  assert.equal(config.minConfidence, 'low');
  assert.equal(config.kind, 'any');
  assert.equal(config.timeoutSec, 45);
  assert.equal(config.statePath, '/tmp/state.json');
  assert.equal(config.sinceHours, 48);
  assert.equal(config.limit, 100);
});
