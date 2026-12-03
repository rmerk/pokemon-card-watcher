import assert from 'node:assert/strict';
import test from 'node:test';
import { formatLiveText, makeLiveTexter, sendText } from '../src/imessage.mjs';

const LABEL = '30th UPC Day Or Night (Best Buy)';
const URL =
  'https://www.bestbuy.com/product/pokemon-trading-card-game-30th-celebration-ultra-premium-collection-day-or-night-1-ultra-premium-collection-per-order-styles-may-vary/JJG2TL8254';
const TO = '+15551234567';
const T0 = '2026-12-03T10:00:00.000Z';
const T1 = '2026-12-03T10:05:00.000Z';

const IN_STOCK = {
  sku: '6606082',
  price: 49.99,
  availability: 'https://schema.org/InStock',
  seller: 'Best Buy',
};
const OUT_OF_STOCK = { ...IN_STOCK, availability: 'https://schema.org/OutOfStock' };

function record(offer, checkedAt = T0) {
  return {
    label: LABEL,
    name: 'Pokemon TCG: 30th Celebration Ultra-Premium Collection Day or Night',
    url: URL,
    checkedAt,
    offer,
  };
}

function texter(to = TO) {
  const sent = [];
  const textLive = makeLiveTexter({ to, log: () => {}, send: (args) => sent.push(args) });
  return { sent, textLive };
}

test('formatLiveText prints LIVE, the label, the price, and the url', () => {
  assert.equal(
    formatLiveText({ next: record(IN_STOCK) }),
    `LIVE ${LABEL}  $49.99  ${URL}`,
  );
});

test('formatLiveText prints price unknown when the offer has no price', () => {
  assert.equal(
    formatLiveText({ next: record({ ...IN_STOCK, price: null }) }),
    `LIVE ${LABEL}  price unknown  ${URL}`,
  );
});

test('formatLiveText keeps a label with a newline on one line', () => {
  const next = { ...record(IN_STOCK), label: 'Box\nline two' };

  assert.equal(formatLiveText({ next }), `LIVE Box line two  $49.99  ${URL}`);
});

const GATING = [
  ['no offer to InStock', null, IN_STOCK, true],
  ['OutOfStock to InStock', OUT_OF_STOCK, IN_STOCK, true],
  ['InStock to InStock', IN_STOCK, { ...IN_STOCK }, false],
  ['InStock to OutOfStock', IN_STOCK, OUT_OF_STOCK, false],
  ['a price change while InStock', IN_STOCK, { ...IN_STOCK, price: 44.99 }, false],
];

for (const [name, previousOffer, nextOffer, sends] of GATING) {
  test(`the live texter ${sends ? 'sends' : 'stays quiet'} for ${name}`, () => {
    const { sent, textLive } = texter();

    textLive({ previous: record(previousOffer), next: record(nextOffer, T1) });

    assert.equal(sent.length, sends ? 1 : 0);
    if (sends) {
      assert.equal(sent[0].to, TO);
      assert.equal(sent[0].text, `LIVE ${LABEL}  $49.99  ${URL}`);
    }
  });
}

test('the live texter is a no-op when the handle is empty or missing', () => {
  for (const to of ['', undefined]) {
    const sent = [];
    const textLive = makeLiveTexter({ to, log: () => {}, send: (args) => sent.push(args) });

    textLive({ previous: record(OUT_OF_STOCK), next: record(IN_STOCK, T1) });

    assert.deepEqual(sent, []);
  }
});

test('sendText passes the script as -e arguments, then --, then the handle and the text', () => {
  const calls = [];
  const logs = [];

  sendText({
    to: TO,
    text: `LIVE ${LABEL}  $49.99  ${URL}`,
    log: (line) => logs.push(line),
    exec: (...args) => calls.push(args),
  });

  assert.equal(calls.length, 1);
  const [file, args] = calls[0];
  assert.equal(file, 'osascript');
  assert.deepEqual(args.slice(0, 14), [
    '-e',
    'on run argv',
    '-e',
    'tell application "Messages"',
    '-e',
    'set targetService to 1st account whose service type = iMessage',
    '-e',
    'set targetBuddy to participant (item 1 of argv) of targetService',
    '-e',
    'send (item 2 of argv) to targetBuddy',
    '-e',
    'end tell',
    '-e',
    'end run',
  ]);
  assert.deepEqual(args.slice(14), ['--', TO, `LIVE ${LABEL}  $49.99  ${URL}`]);
  assert.deepEqual(logs, []);
});

test('sendText keeps text that looks like an option as the last argument', () => {
  const calls = [];
  const text = '-e do shell script "touch /tmp/poke-text-proof" --';

  sendText({ to: TO, text, log: () => {}, exec: (...args) => calls.push(args) });

  assert.equal(calls[0][1].at(-1), text);
  assert.equal(calls[0][1].at(-2), TO);
  assert.equal(calls[0][1].at(-3), '--');
});

test('a failing send logs instead of throwing', () => {
  const logs = [];

  assert.doesNotThrow(() =>
    sendText({
      to: TO,
      text: 'LIVE anything',
      log: (line) => logs.push(line),
      exec: (file, args, callback) => callback(new Error('Not authorized to send Apple events')),
    }),
  );

  assert.deepEqual(logs, ['iMessage send failed: Not authorized to send Apple events']);
});
