import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatLeadText,
  formatLiveText,
  formatSearchText,
  makeLeadTexter,
  makeLiveTexter,
  makeSearchTexter,
  sendText,
} from '../src/imessage.mjs';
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

test('formatLiveText prints LIVE, the label, the price, and the url', () => {
  assert.equal(
    formatLiveText({ next: observation() }),
    'LIVE 30th UPC Day (Pokemon Center)  $179.99  ' + URL,
  );
});

test('formatLiveText says price unknown when there is no price', () => {
  assert.match(formatLiveText({ next: observation({ price: null }) }), /price unknown/);
});

test('formatLiveText keeps a label with a newline on one line', () => {
  const text = formatLiveText({ next: observation({ label: 'two\nlines' }) });
  assert.equal(text.includes('\n'), false);
  assert.match(text, /two lines/);
});

test('the live texter sends when an offer becomes buyable', () => {
  const sent = [];
  const textLive = makeLiveTexter({ to: '+15551234567', send: (args) => sent.push(args) });

  textLive({
    previous: observation({ availability: AVAILABILITY.OUT_OF_STOCK }),
    next: observation(),
    kind: 'live',
  });

  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, '+15551234567');
  assert.match(sent[0].text, /^LIVE /);
});

test('the live texter sends when the item appears from no prior state', () => {
  const sent = [];
  const textLive = makeLiveTexter({ to: '+15551234567', send: (args) => sent.push(args) });
  textLive({ previous: undefined, next: observation(), kind: 'live' });
  assert.equal(sent.length, 1);
});

const POST = {
  text: 'Target restocked the 30th Celebration Ultra-Premium Collection',
  url: 'https://nitter.tiekoetter.is/PokemonRestocks/status/1990000000000000002#m',
};

test('formatLeadText prints LEAD, the keyword, the 160-character preview, and the url', () => {
  const post = { ...POST, text: 'x'.repeat(200) };

  assert.equal(
    formatLeadText({ keyword: 'target', post }),
    `LEAD target  ${'x'.repeat(160)}  ${POST.url}`,
  );
});

test('formatLeadText keeps a keyword or post text with a newline on one line', () => {
  const lead = { keyword: 'tar\nget', post: { ...POST, text: 'Line one\nline two' } };

  assert.equal(formatLeadText(lead), `LEAD tar get  Line one line two  ${POST.url}`);
});

test('the lead texter sends when enabled and the handle is set', () => {
  const sent = [];
  const textLead = makeLeadTexter({
    to: '+15551234567',
    enabled: true,
    log: () => {},
    send: (args) => sent.push(args),
  });

  textLead({ keyword: 'walmart', post: POST });

  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, '+15551234567');
  assert.equal(sent[0].text, `LEAD walmart  ${POST.text}  ${POST.url}`);
});

test('the lead texter is a no-op when disabled or the handle is empty', () => {
  const cases = [
    { to: '+15551234567', enabled: false },
    { to: '', enabled: true },
    { to: undefined, enabled: true },
  ];

  for (const { to, enabled } of cases) {
    const sent = [];
    const textLead = makeLeadTexter({ to, enabled, log: () => {}, send: (args) => sent.push(args) });

    textLead({ keyword: 'target', post: POST });

    assert.deepEqual(sent, []);
  }
});

test('the live texter stays quiet when the offer was already buyable', () => {
  const sent = [];
  const textLive = makeLiveTexter({ to: '+15551234567', send: (args) => sent.push(args) });
  textLive({ previous: observation(), next: observation({ price: 179.99 }), kind: 'live' });
  assert.equal(sent.length, 0);
});

const SEARCH_ENTRY = { label: 'Costco 30th Celebration' };
const SEARCH_PRODUCT = {
  title: 'Pokemon TCG 30th Celebration Ultra-Premium Collection',
  price: 179.99,
  url: 'https://www.costco.com/pokemon-tcg-30th-celebration.product.100123.html',
};

test('formatSearchText prints FOUND, the label, the price, the title, and the url', () => {
  assert.equal(
    formatSearchText({ entry: SEARCH_ENTRY, product: SEARCH_PRODUCT }),
    `FOUND Costco 30th Celebration  $179.99  ${SEARCH_PRODUCT.title}  ${SEARCH_PRODUCT.url}`,
  );
});

test('formatSearchText prints price unknown when the product has no price', () => {
  assert.equal(
    formatSearchText({ entry: SEARCH_ENTRY, product: { ...SEARCH_PRODUCT, price: null } }),
    `FOUND Costco 30th Celebration  price unknown  ${SEARCH_PRODUCT.title}  ${SEARCH_PRODUCT.url}`,
  );
});

test('the search texter sends when the handle is set and is a no-op without one', () => {
  const sent = [];
  const textSearch = makeSearchTexter({
    to: '+15551234567',
    log: () => {},
    send: (args) => sent.push(args),
  });

  textSearch({ entry: SEARCH_ENTRY, product: SEARCH_PRODUCT });

  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, '+15551234567');
  assert.equal(sent[0].text, formatSearchText({ entry: SEARCH_ENTRY, product: SEARCH_PRODUCT }));

  for (const to of ['', undefined]) {
    const quiet = [];
    const noop = makeSearchTexter({ to, log: () => {}, send: (args) => quiet.push(args) });

    noop({ entry: SEARCH_ENTRY, product: SEARCH_PRODUCT });

    assert.deepEqual(quiet, []);
  }
});

test('the live texter stays quiet for a non-buyable state', () => {
  const sent = [];
  const textLive = makeLiveTexter({ to: '+15551234567', send: (args) => sent.push(args) });
  textLive({
    previous: observation({ availability: AVAILABILITY.CHALLENGE }),
    next: observation({ availability: AVAILABILITY.OUT_OF_STOCK }),
    kind: 'changed',
  });
  assert.equal(sent.length, 0);
});

test('the live texter stays quiet for in-store-only stock', () => {
  const sent = [];
  const textLive = makeLiveTexter({ to: '+15551234567', send: (args) => sent.push(args) });
  textLive({
    previous: observation({ availability: AVAILABILITY.OUT_OF_STOCK }),
    next: observation({ availability: AVAILABILITY.IN_STORE_ONLY, price: 49.99, maxPrice: 49.99 }),
    kind: 'changed',
  });
  assert.equal(sent.length, 0);
});

test('the live texter is a no-op without a destination', () => {
  const sent = [];
  const textLive = makeLiveTexter({ to: '', send: (args) => sent.push(args) });
  textLive({ previous: undefined, next: observation(), kind: 'live' });
  assert.equal(sent.length, 0);
});

test('sendText passes the destination and text as separate argv entries', () => {
  const calls = [];
  sendText({
    to: '+15551234567',
    text: 'LIVE thing  $1  https://example.com',
    log: () => {},
    exec: (file, args, callback) => {
      calls.push({ file, args });
      callback(null);
    },
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].file, 'osascript');
  const { args } = calls[0];
  assert.equal(args.at(-2), '+15551234567');
  assert.equal(args.at(-1), 'LIVE thing  $1  https://example.com');
  assert.equal(args.at(-3), '--');
});

test('sendText logs a failed send instead of throwing', () => {
  const logged = [];
  sendText({
    to: '+15551234567',
    text: 'x',
    log: (message) => logged.push(message),
    exec: (file, args, callback) => callback(new Error('Messages is not running')),
  });

  assert.equal(logged.length, 1);
  assert.match(logged[0], /iMessage send failed: Messages is not running/);
});
