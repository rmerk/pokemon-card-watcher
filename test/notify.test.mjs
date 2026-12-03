import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { formatChange, formatLead, makeLeadNotifier, makeNotifier } from '../src/notify.mjs';

const LABEL = '30th UPC Day Or Night (Best Buy)';
const URL =
  'https://www.bestbuy.com/product/pokemon-trading-card-game-30th-celebration-ultra-premium-collection-day-or-night-1-ultra-premium-collection-per-order-styles-may-vary/JJG2TL8254';
const NAME = 'Pokemon TCG: 30th Celebration Ultra-Premium Collection Day or Night';
const OFFER = {
  sku: '6606082',
  price: 49.99,
  availability: 'https://schema.org/InStock',
  seller: 'Best Buy',
};
const PREVIOUS = {
  label: LABEL,
  name: NAME,
  url: URL,
  checkedAt: '2026-12-03T10:00:00.000Z',
  offer: OFFER,
};
const NEXT = {
  ...PREVIOUS,
  offer: { ...OFFER, price: 44.99 },
  checkedAt: '2026-12-03T10:05:00.000Z',
};

test('formatChange prints one line with the timestamp, label, name, price change, availability, and url', () => {
  const line = formatChange({ previous: PREVIOUS, next: NEXT });

  assert.equal(line.includes('\n'), false);
  assert.match(
    line,
    /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}  30th UPC Day Or Night \(Best Buy\)  Pokemon TCG: 30th Celebration Ultra-Premium Collection Day or Night  \$49\.99 -> \$44\.99  InStock  https:\/\/www\.bestbuy\.com\/product\/.*JJG2TL8254$/,
  );
});

test('formatChange prints no MSRP offer when the next state has no qualifying offer', () => {
  const line = formatChange({ previous: PREVIOUS, next: { ...NEXT, offer: null } });

  assert.ok(line.includes('no MSRP offer'), line);
  assert.ok(line.includes('  unknown  '), line);
  assert.equal(line.includes('->'), false);
});

test('formatChange prints only the current price when the MSRP offer appears', () => {
  const line = formatChange({ previous: { ...PREVIOUS, offer: null }, next: PREVIOUS });

  assert.ok(line.includes('  $49.99  InStock  '), line);
  assert.equal(line.includes('->'), false);
});

test('formatChange omits the arrow when only availability changed', () => {
  const next = {
    ...PREVIOUS,
    offer: { ...OFFER, availability: 'https://schema.org/OutOfStock' },
    checkedAt: '2026-12-03T10:05:00.000Z',
  };
  const line = formatChange({ previous: PREVIOUS, next });

  assert.ok(line.includes('  $49.99  OutOfStock  '), line);
  assert.equal(line.includes('->'), false);
});

test('formatChange prints unknown for a missing price or availability', () => {
  const previous = { ...PREVIOUS, offer: { ...OFFER, price: null, availability: null } };
  const line = formatChange({
    previous,
    next: { ...previous, checkedAt: '2026-12-03T10:05:00.000Z' },
  });

  assert.ok(line.includes('  unknown  unknown  '), line);
});

test('formatChange keeps a product name with a newline on one line', () => {
  const line = formatChange({ previous: PREVIOUS, next: { ...NEXT, name: 'Box\nline two' } });

  assert.equal(line.includes('\n'), false);
  assert.ok(line.includes('Box line two'), line);
});

test('formatLead prints one line with the local time, lead, keyword, 160-character preview, and url', () => {
  const text = 'x'.repeat(200);
  const line = formatLead({
    checkedAt: '2026-12-03T10:00:00.000Z',
    keyword: 'target',
    post: { text, url: 'https://nitter.tiekoetter.is/PokemonRestocks/status/1#m' },
  });

  assert.equal(line.includes('\n'), false);
  assert.match(
    line,
    /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}  lead  target  x{160}  https:\/\/nitter\.tiekoetter\.is\/PokemonRestocks\/status\/1#m$/,
  );
});

test('makeLeadNotifier logs the lead line and stays quiet off macOS', () => {
  const lines = [];
  const notify = makeLeadNotifier({ macNotify: false, log: (line) => lines.push(line) });

  notify({
    checkedAt: '2026-12-03T10:00:00.000Z',
    keyword: 'walmart',
    post: { text: 'Walmart restocked the 30th UPC', url: 'https://nitter.tiekoetter.is/PokemonRestocks/status/2#m' },
  });

  assert.equal(lines.length, 1);
  assert.match(lines[0], /  lead  walmart  Walmart restocked the 30th UPC  https:\/\/nitter/);
});

test('makeNotifier logs the change and stays quiet off macOS', () => {
  const lines = [];
  const notify = makeNotifier({ macNotify: false, log: (line) => lines.push(line) });

  notify({ previous: PREVIOUS, next: NEXT });

  assert.equal(lines.length, 1);
  assert.match(lines[0], /30th UPC Day Or Night \(Best Buy\).*\$49\.99 -> \$44\.99.*InStock/);
});

test(
  'makeNotifier never lets a label or product name reach osascript as an option',
  { skip: process.platform !== 'darwin' },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'poke-rce-'));
    const proof = join(dir, 'NOTIFY_RCE_PROOF');
    const logs = [];
    const injection = `-e property x : do shell script "touch ${proof}" --`;
    try {
      const notify = makeNotifier({ macNotify: true, log: (line) => logs.push(line) });
      notify({
        previous: { ...PREVIOUS, label: injection },
        next: { ...NEXT, label: injection, name: injection },
      });
      await delay(750);
      assert.equal(existsSync(proof), false, 'osascript executed the label or product name');
      assert.deepEqual(
        logs.filter((line) => line.includes('macOS notification failed')),
        [],
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
