import assert from 'node:assert/strict';
import test from 'node:test';
import { runCheck } from '../src/check.mjs';
import { readConfig } from '../src/config.mjs';

const MATCH = {
  id: 'match',
  detectedAt: '2026-12-01T10:00:00.000Z',
  retailer: 'target',
  kind: 'restock',
  title: 'Pitch Black Elite Trainer Box',
  productUrl: 'https://example.com/match',
  confidence: 'high',
  endedAt: null,
  price: 59.99,
  msrp: 49.99,
  markupPct: 5,
};

const MISMATCH = {
  ...MATCH,
  id: 'mismatch',
  title: 'Prismatic Evolutions Elite Trainer Box',
  markupPct: 0,
};

const OVER_MARKUP = {
  ...MATCH,
  id: 'over',
  title: 'Pitch Black Scaled Lot',
  markupPct: 40,
};

test('runCheck filters locally, dedupes by id, and reports what it showed', async () => {
  const rows = [MATCH, MISMATCH, OVER_MARKUP, { ...MATCH }, { id: 'broken' }];
  const lines = [];

  const result = await runCheck({
    callTool: async () => rows,
    config: readConfig({ POKE_QUERY: 'pitch black', POKE_MAX_MARKUP_PCT: '10' }),
    log: (line) => lines.push(line),
  });

  assert.deepEqual(result, { shown: 1, skipped: 1, capped: false });
  assert.equal(lines.length, 2);
  assert.match(lines[0], /Pitch Black Elite Trainer Box/);
  assert.doesNotMatch(lines[0], /Prismatic|Scaled/);
  assert.equal(lines[1], '1 drop(s) shown in the last 24h, 1 malformed row(s) skipped');
});

test('runCheck notes when the API returned exactly the requested limit', async () => {
  const rows = [MATCH, { ...MATCH, id: 'match-2', title: 'Pitch Black Booster Box' }];
  const lines = [];

  const result = await runCheck({
    callTool: async () => rows,
    config: readConfig({ POKE_QUERY: 'pitch black', POKE_LIMIT: '2' }),
    log: (line) => lines.push(line),
  });

  assert.deepEqual(result, { shown: 2, skipped: 0, capped: true });
  assert.equal(lines.length, 3);
  assert.equal(lines[2], '2 drop(s) shown (limit 2) in the last 24h');
});
