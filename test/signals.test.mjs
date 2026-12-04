import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MIN_INTERVAL_SEC,
  USER_AGENT,
  detectQueue,
  isBlocked,
  parseFeed,
  parseRobots,
  parseSignals,
  readBestBuy,
  robotsAllows,
  runSignalsOnce,
} from '../src/signals.mjs';

const RSS = (items) => `<?xml version="1.0"?><rss version="2.0"><channel><title>x</title>${items
  .map(([id, title]) => `<item><title>"${title}"</title><link>https://ex.com/${id}</link><guid>https://ex.com/${id}</guid></item>`)
  .join('')}</channel></rss>`;

function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    const route = routes(url, calls.length);
    return {
      status: route.status ?? 200,
      headers: new Headers(route.headers ?? {}),
      text: async () => route.body ?? '',
    };
  };
  fn.calls = calls;
  return fn;
}

function emptyState() {
  return { version: 1, sources: {}, stopped: {} };
}

test('parseSignals rejects an interval under the floor for its kind', () => {
  assert.throws(
    () => parseSignals([{ id: 'q', kind: 'queue', retailer: 'PC', url: 'https://ex.com/', minIntervalSec: 600 }]),
    /at least 1800/,
  );
  const [source] = parseSignals([{ id: 'q', kind: 'queue', retailer: 'PC', url: 'https://ex.com/' }]);
  assert.equal(source.minIntervalSec, MIN_INTERVAL_SEC.queue);
});

test('parseSignals rejects plain http, unknown kinds, and repeated ids', () => {
  assert.throws(() => parseSignals([{ id: 'f', kind: 'feed', url: 'http://ex.com/rss' }]), /https/);
  assert.throws(() => parseSignals([{ id: 'f', kind: 'scrape', url: 'https://ex.com/' }]), /unknown kind/);
  const feed = { id: 'f', kind: 'feed', url: 'https://ex.com/rss' };
  assert.throws(() => parseSignals([feed, feed]), /repeats id/);
});

test('the shipped signals.json parses', async () => {
  const { loadSignals } = await import('../src/signals.mjs');
  const sources = await loadSignals(new URL('../signals.json', import.meta.url));
  const pc = sources.find((s) => s.site === 'www.pokemoncenter.com');
  assert.equal(pc.enabled, false, 'Pokemon Center stays off while the IP block stands');
  assert.ok(pc.minIntervalSec >= 1800);
});

test('parseFeed reads RSS items and Atom entries', () => {
  assert.deepEqual(parseFeed(RSS([['a', 'Pokémon Center queue is live &amp; open']])), [
    { id: 'https://ex.com/a', title: 'Pokémon Center queue is live & open', url: 'https://ex.com/a' },
  ]);
  const atom = '<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>tag:1</id><title>Target drawing</title><link rel="alternate" href="https://ex.com/t"/></entry></feed>';
  assert.deepEqual(parseFeed(atom), [{ id: 'tag:1', title: 'Target drawing', url: 'https://ex.com/t' }]);
  assert.throws(() => parseFeed('<html><body>hi</body></html>'), /not an RSS/);
});

test('isBlocked flags block statuses and challenge pages, not ordinary pages', () => {
  assert.equal(isBlocked({ status: 403, body: '' }), 'http 403');
  assert.equal(isBlocked({ status: 429, body: '' }), 'http 429');
  assert.match(isBlocked({ status: 200, body: '<script src="https://ct.captcha-delivery.com/c.js">' }), /challenge/);
  assert.equal(isBlocked({ status: 200, body: '<html><title>Pokémon Center</title></html>' }), null);
  assert.equal(isBlocked({ status: 503, body: 'maintenance' }), null);
});

test('detectQueue sees a Queue-it redirect or waiting room text', () => {
  assert.equal(detectQueue({ status: 302, location: 'https://pokemon.queue-it.net/?c=x' }).open, true);
  assert.equal(detectQueue({ status: 200, body: 'You are now in line. Thank you for waiting.' }).open, true);
  assert.equal(detectQueue({ status: 200, body: '<title>Pokémon Center</title>' }).open, false);
});

test('readBestBuy needs online, orderable, first party, and under the ceiling', () => {
  const ok = { onlineAvailability: true, orderable: 'Available', salePrice: 49.99, marketplace: false };
  assert.equal(readBestBuy(ok, 49.99).buyable, true);
  assert.equal(readBestBuy({ ...ok, salePrice: 50 }, 49.99).buyable, false);
  assert.equal(readBestBuy({ ...ok, marketplace: true }, 49.99).buyable, false);
  assert.equal(readBestBuy({ ...ok, orderable: 'SoldOut' }, 49.99).buyable, false);
  assert.equal(readBestBuy({ ...ok, onlineAvailability: false }, 49.99).buyable, false);
});

test('robots rules: longest match wins and only * applies', () => {
  const rules = parseRobots('User-agent: Googlebot\nDisallow: /\n\nUser-agent: *\nDisallow: /cart\nAllow: /cart/public\nDisallow: /*?q=\n');
  assert.equal(robotsAllows(rules, '/'), true);
  assert.equal(robotsAllows(rules, '/cart/checkout'), false);
  assert.equal(robotsAllows(rules, '/cart/public/x'), true);
  assert.equal(robotsAllows(rules, '/search?q=pokemon'), false);
});

test('a feed seeds silently, then alerts once per new matching post', async () => {
  const sources = parseSignals([{ id: 'f', kind: 'feed', url: 'https://ex.com/rss', keywords: ['queue'] }]);
  const state = emptyState();
  const alerts = [];
  let items = [['1', 'Pokémon Center queue is live']];
  const fetch = fakeFetch(() => ({ body: RSS(items) }));
  let clock = 0;
  const run = () => runSignalsOnce({ sources, state, notify: (a) => alerts.push(a), fetch, now: () => clock, log: () => {} });

  await run();
  assert.equal(alerts.length, 0, 'first read seeds');
  assert.equal(fetch.calls[0].init.headers['user-agent'], USER_AGENT);

  items = [['2', 'Target drawing open'], ['3', 'Pokémon Center queue just opened'], ...items];
  clock += 60_000;
  await run();
  assert.equal(fetch.calls.length, 1, 'not due yet');

  clock += 600_000;
  await run();
  assert.deepEqual(alerts.map((a) => a.url), ['https://ex.com/3']);

  clock += 600_000;
  await run();
  assert.equal(alerts.length, 1, 'no repeat alerts');
});

test('the first block stops every source on that site and alerts once', async () => {
  const sources = parseSignals([
    { id: 'pc-queue', kind: 'queue', retailer: 'PC', url: 'https://www.pokemoncenter.com/' },
    { id: 'pc-queue-2', kind: 'queue', retailer: 'PC', url: 'https://www.pokemoncenter.com/category/new' },
  ]);
  const state = emptyState();
  const alerts = [];
  const fetch = fakeFetch((url) =>
    url.endsWith('/robots.txt') ? { body: 'User-agent: *\nDisallow: /cart' } : { status: 403, body: 'captcha-delivery' },
  );
  let clock = 0;
  const run = () => runSignalsOnce({ sources, state, notify: (a) => alerts.push(a), fetch, now: () => clock, log: () => {} });

  await run();
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].kind, 'blocked');
  assert.ok(state.stopped['www.pokemoncenter.com']);
  const callsAfterBlock = fetch.calls.length;
  assert.equal(callsAfterBlock, 2, 'robots.txt and one page, then nothing');

  clock += 10 * 3600_000;
  await run();
  assert.equal(fetch.calls.length, callsAfterBlock, 'a stopped site gets no more requests');
});

test('a queue alerts when it opens, not while it stays open', async () => {
  const sources = parseSignals([{ id: 'q', kind: 'queue', retailer: 'PC', url: 'https://ex.com/' }]);
  const state = emptyState();
  const alerts = [];
  let page = { status: 200, body: '<title>shop</title>' };
  const fetch = fakeFetch((url) => (url.endsWith('/robots.txt') ? { status: 404 } : page));
  let clock = 0;
  const run = async () => {
    await runSignalsOnce({ sources, state, notify: (a) => alerts.push(a), fetch, now: () => clock, log: () => {} });
    clock += 1800_000;
  };

  await run();
  page = { status: 302, headers: { location: 'https://shop.queue-it.net/?c=1' } };
  await run();
  await run();
  assert.deepEqual(alerts.map((a) => a.kind), ['queue']);
  assert.equal(fetch.calls.at(-1).init.redirect, 'manual');
});

test('a queue page disallowed by robots.txt is skipped, not fetched', async () => {
  const sources = parseSignals([{ id: 'q', kind: 'queue', retailer: 'X', url: 'https://ex.com/drops' }]);
  const fetch = fakeFetch((url) => (url.endsWith('/robots.txt') ? { body: 'User-agent: *\nDisallow: /drops' } : { body: '' }));
  await runSignalsOnce({ sources, state: emptyState(), notify: () => {}, fetch, now: () => 0, log: () => {} });
  assert.deepEqual(fetch.calls.map((c) => c.url), ['https://ex.com/robots.txt']);
});

test('Best Buy API sources wait for a key and alert on becoming buyable', async () => {
  const sources = parseSignals([{ id: 'b', kind: 'bestbuy', sku: '6685559', maxPrice: 49.99 }]);
  const state = emptyState();
  const alerts = [];
  let product = { onlineAvailability: false, orderable: 'SoldOut', salePrice: 49.99 };
  const fetch = fakeFetch(() => ({ body: JSON.stringify(product) }));
  let clock = 0;
  const run = async (bestBuyKey) => {
    await runSignalsOnce({ sources, state, notify: (a) => alerts.push(a), fetch, now: () => clock, log: () => {}, bestBuyKey });
    clock += 900_000;
  };

  await run('');
  assert.equal(fetch.calls.length, 0);
  await run('k');
  product = { onlineAvailability: true, orderable: 'Available', salePrice: 49.99, url: 'https://bestbuy.com/x' };
  await run('k');
  await run('k');
  assert.deepEqual(alerts.map((a) => [a.kind, a.url]), [['stock', 'https://bestbuy.com/x']]);
});

test('Discord sources read a channel with the bot token and skip without one', async () => {
  const sources = parseSignals([{ id: 'd', kind: 'discord', guildId: '1', channelId: '2', keywords: ['walmart'] }]);
  const state = emptyState();
  const alerts = [];
  let messages = [{ id: '10', content: 'old walmart post' }];
  const fetch = fakeFetch(() => ({ body: JSON.stringify(messages) }));
  let clock = 0;
  const run = async (discordToken) => {
    await runSignalsOnce({ sources, state, notify: (a) => alerts.push(a), fetch, now: () => clock, log: () => {}, discordToken });
    clock += 300_000;
  };
  await run('');
  assert.equal(fetch.calls.length, 0);
  await run('t');
  assert.equal(fetch.calls[0].init.headers.authorization, 'Bot t');
  messages = [{ id: '12', content: 'Walmart drawing open now' }, { id: '11', content: 'unrelated' }, ...messages];
  await run('t');
  assert.deepEqual(alerts.map((a) => a.url), ['https://discord.com/channels/1/2/12']);
});
