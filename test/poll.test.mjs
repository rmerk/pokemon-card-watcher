import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runPoller } from '../src/poll.mjs';
import { makeProductFetcher } from '../src/fetcher.mjs';

const BEST_BUY_URL =
  'https://www.bestbuy.com/product/pokemon-trading-card-game-30th-celebration-ultra-premium-collection-day-or-night-1-ultra-premium-collection-per-order-styles-may-vary/JJG2TL8254';
const POKE_CENTER_URL = 'https://www.pokemoncenter.com/product/10-10448-121';

const BEST_BUY = {
  label: '30th UPC Day Or Night (Best Buy)',
  url: BEST_BUY_URL,
  seller: 'Best Buy',
  maxPrice: 179.99,
};
const POKE_CENTER = {
  label: '30th UPC Day (Pokemon Center)',
  url: POKE_CENTER_URL,
  seller: 'Pokémon Center',
  maxPrice: 179.99,
};

const T0 = '2026-12-03T10:00:00.000Z';
const T1 = '2026-12-03T10:05:00.000Z';

function offer(entry, overrides = {}) {
  return {
    sku: `${entry.url}-sku`,
    price: entry.maxPrice,
    availability: 'https://schema.org/InStock',
    seller: entry.seller,
    ...overrides,
  };
}

function record(entry, selectedOffer, checkedAt = T0) {
  return {
    label: entry.label,
    name: `${entry.label} product`,
    url: entry.url,
    checkedAt,
    seller: entry.seller,
    maxPrice: entry.maxPrice,
    offer: selectedOffer,
  };
}

function stateWith(...records) {
  return { products: Object.fromEntries(records.map((item) => [item.url, item])) };
}

async function tempStatePath(t) {
  const dir = await mkdtemp(join(tmpdir(), 'poke-poll-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, 'products.json');
}

async function readState(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

function poll({
  statePath,
  watchlist = [BEST_BUY],
  fetchProduct,
  notifier = () => {},
  iterations = 1,
  intervalMs = 60_000,
  sleeps = [],
  logs = [],
  now = () => Date.now(),
}) {
  return runPoller({
    watchlist,
    fetchProduct,
    notifier,
    statePath,
    intervalMs,
    iterations,
    sleep: async (ms) => sleeps.push(ms),
    now,
    log: (line) => logs.push(line),
  });
}

function fetchFromPayloads(payloads, now = new Date(T0)) {
  return makeProductFetcher({
    runFetcher: async ({ url }) => payloads[url],
    pythonPath: 'python',
    fetcherPath: 'fetcher.py',
    timeoutMs: 1000,
    now: () => now,
  });
}

test('the first check of each url seeds it silently and saves the watch-list state shape', async (t) => {
  const statePath = await tempStatePath(t);
  const notified = [];
  const fetched = [];
  const watchlist = [BEST_BUY, POKE_CENTER];

  await poll({
    statePath,
    watchlist,
    fetchProduct: async (entry) => {
      fetched.push(entry.url);
      return record(entry, offer(entry));
    },
    notifier: (change) => notified.push(change),
  });

  assert.deepEqual(fetched, [BEST_BUY_URL, POKE_CENTER_URL]);
  assert.deepEqual(notified, []);
  assert.deepEqual(
    await readState(statePath),
    stateWith(record(BEST_BUY, offer(BEST_BUY)), record(POKE_CENTER, offer(POKE_CENTER))),
  );
});

test('each entry selects its own seller and never a cheaper marketplace offer', async (t) => {
  const statePath = await tempStatePath(t);
  const payloads = {
    [BEST_BUY_URL]: {
      ok: true,
      name: 'Best Buy product',
      offers: [
        { sku: 'market-1', price: 99, availability: 'https://schema.org/InStock', seller: 'WeTheHobby' },
        offer(BEST_BUY),
      ],
    },
    [POKE_CENTER_URL]: {
      ok: true,
      name: 'Pokemon Center product',
      offers: [
        { sku: 'market-2', price: 99, availability: 'https://schema.org/InStock', seller: 'TCGPlayer' },
        offer(POKE_CENTER),
      ],
    },
  };

  await poll({ statePath, watchlist: [BEST_BUY, POKE_CENTER], fetchProduct: fetchFromPayloads(payloads) });

  const state = await readState(statePath);
  assert.equal(state.products[BEST_BUY_URL].offer.seller, 'Best Buy');
  assert.equal(state.products[POKE_CENTER_URL].offer.seller, 'Pokémon Center');
});

test('each entry applies its own price ceiling', async (t) => {
  const statePath = await tempStatePath(t);
  const watchlist = [
    { ...BEST_BUY, maxPrice: 179.99 },
    { ...POKE_CENTER, maxPrice: 200 },
  ];
  const payloads = {
    [BEST_BUY_URL]: {
      ok: true,
      name: 'Best Buy product',
      offers: [offer(BEST_BUY, { price: 189.99 })],
    },
    [POKE_CENTER_URL]: {
      ok: true,
      name: 'Pokemon Center product',
      offers: [offer(POKE_CENTER, { price: 189.99 })],
    },
  };

  await poll({ statePath, watchlist, fetchProduct: fetchFromPayloads(payloads) });

  const state = await readState(statePath);
  assert.equal(state.products[BEST_BUY_URL].offer, null);
  assert.equal(state.products[POKE_CENTER_URL].offer.price, 189.99);
});

test('one entry failing leaves its state alone and does not stop the other entry', async (t) => {
  const statePath = await tempStatePath(t);
  const bestBuyBefore = record(BEST_BUY, offer(BEST_BUY), T0);
  const centerBefore = record(POKE_CENTER, offer(POKE_CENTER), T0);
  await writeFile(statePath, JSON.stringify(stateWith(bestBuyBefore, centerBefore)));
  const notified = [];
  const logs = [];

  await poll({
    statePath,
    watchlist: [BEST_BUY, POKE_CENTER],
    fetchProduct: async (entry) => {
      if (entry.url === BEST_BUY_URL) throw new Error('Best Buy blocked the request');
      return record(POKE_CENTER, offer(POKE_CENTER, { price: 169.99 }), T1);
    },
    notifier: (change) => notified.push(change),
    logs,
  });

  const state = await readState(statePath);
  assert.equal(notified.length, 1);
  assert.equal(notified[0].next.url, POKE_CENTER_URL);
  assert.deepEqual(state.products[BEST_BUY_URL], bestBuyBefore);
  assert.equal(state.products[POKE_CENTER_URL].offer.price, 169.99);
  assert.ok(logs.some((line) => line.includes('Best Buy blocked the request')));
});

test('a url with no state seeds silently while the other entry still checks', async (t) => {
  const statePath = await tempStatePath(t);
  await writeFile(statePath, JSON.stringify(stateWith(record(BEST_BUY, offer(BEST_BUY), T0))));
  const notified = [];
  const logs = [];

  await poll({
    statePath,
    watchlist: [BEST_BUY, POKE_CENTER],
    fetchProduct: async (entry) => record(entry, offer(entry), T1),
    notifier: (change) => notified.push(change),
    logs,
  });

  assert.deepEqual(notified, []);
  assert.ok(logs.some((line) => line.includes(POKE_CENTER.label) && line.includes('Seeding')));
  assert.deepEqual(
    await readState(statePath),
    stateWith(record(BEST_BUY, offer(BEST_BUY), T1), record(POKE_CENTER, offer(POKE_CENTER), T1)),
  );
});

for (const entry of [BEST_BUY, POKE_CENTER]) {
  test(`${entry.label}: a null to present offer notifies`, async (t) => {
    const statePath = await tempStatePath(t);
    const previous = record(entry, null, T0);
    const next = record(entry, offer(entry), T1);
    await writeFile(statePath, JSON.stringify(stateWith(previous)));
    const notified = [];

    await poll({
      statePath,
      watchlist: [entry],
      fetchProduct: async () => next,
      notifier: (change) => notified.push(change),
    });

    assert.deepEqual(notified, [{ previous, next }]);
    assert.deepEqual(await readState(statePath), stateWith(next));
  });

  test(`${entry.label}: a present to null offer notifies`, async (t) => {
    const statePath = await tempStatePath(t);
    const previous = record(entry, offer(entry), T0);
    const next = record(entry, null, T1);
    await writeFile(statePath, JSON.stringify(stateWith(previous)));
    const notified = [];

    await poll({
      statePath,
      watchlist: [entry],
      fetchProduct: async () => next,
      notifier: (change) => notified.push(change),
    });

    assert.deepEqual(notified, [{ previous, next }]);
    assert.deepEqual(await readState(statePath), stateWith(next));
  });

  test(`${entry.label}: a price change notifies`, async (t) => {
    const statePath = await tempStatePath(t);
    const previous = record(entry, offer(entry), T0);
    const next = record(entry, offer(entry, { price: 169.99 }), T1);
    await writeFile(statePath, JSON.stringify(stateWith(previous)));
    const notified = [];

    await poll({
      statePath,
      watchlist: [entry],
      fetchProduct: async () => next,
      notifier: (change) => notified.push(change),
    });

    assert.deepEqual(notified, [{ previous, next }]);
    assert.deepEqual(await readState(statePath), stateWith(next));
  });

  test(`${entry.label}: an availability change notifies`, async (t) => {
    const statePath = await tempStatePath(t);
    const previous = record(entry, offer(entry), T0);
    const next = record(entry, offer(entry, { availability: 'https://schema.org/OutOfStock' }), T1);
    await writeFile(statePath, JSON.stringify(stateWith(previous)));
    const notified = [];

    await poll({
      statePath,
      watchlist: [entry],
      fetchProduct: async () => next,
      notifier: (change) => notified.push(change),
    });

    assert.deepEqual(notified, [{ previous, next }]);
    assert.deepEqual(await readState(statePath), stateWith(next));
  });

  test(`${entry.label}: an unchanged offer stays silent and still saves the latest check`, async (t) => {
    const statePath = await tempStatePath(t);
    const previous = record(entry, offer(entry), T0);
    const next = record(entry, offer(entry), T1);
    await writeFile(statePath, JSON.stringify(stateWith(previous)));
    const notified = [];

    await poll({
      statePath,
      watchlist: [entry],
      fetchProduct: async () => next,
      notifier: (change) => notified.push(change),
    });

    assert.deepEqual(notified, []);
    assert.deepEqual(await readState(statePath), stateWith(next));
  });

  test(`${entry.label}: two null offers stay silent`, async (t) => {
    const statePath = await tempStatePath(t);
    const previous = record(entry, null, T0);
    const next = record(entry, null, T1);
    await writeFile(statePath, JSON.stringify(stateWith(previous)));
    const notified = [];

    await poll({
      statePath,
      watchlist: [entry],
      fetchProduct: async () => next,
      notifier: (change) => notified.push(change),
    });

    assert.deepEqual(notified, []);
    assert.deepEqual(await readState(statePath), stateWith(next));
  });
}

test('a failing entry backs off on its own schedule while the other entry keeps checking', async (t) => {
  const statePath = await tempStatePath(t);
  let clock = 0;
  const attempts = [];
  const logs = [];

  const summary = await runPoller({
    watchlist: [BEST_BUY, POKE_CENTER],
    statePath,
    intervalMs: 10_000,
    iterations: 4,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    fetchProduct: async (entry) => {
      attempts.push(entry.url);
      if (entry.url === BEST_BUY_URL) throw new Error('Best Buy blocked the request');
      return record(POKE_CENTER, offer(POKE_CENTER), T0);
    },
    notifier: () => {},
    log: (line) => logs.push(line),
  });

  assert.deepEqual(summary, { attempted: 6, failed: 2 });
  assert.equal(attempts.filter((url) => url === BEST_BUY_URL).length, 2);
  assert.equal(attempts.filter((url) => url === POKE_CENTER_URL).length, 4);
  assert.ok(logs.some((line) => line.includes('retrying in 30s')));
  assert.ok(logs.every((line) => !line.includes('retrying in 60s')), logs.join('\n'));
});

test('a failed check in a single iteration reports the failure and promises no retry', async (t) => {
  const statePath = await tempStatePath(t);
  const logs = [];

  const summary = await runPoller({
    watchlist: [BEST_BUY],
    fetchProduct: async () => {
      throw new Error('Best Buy blocked the request');
    },
    notifier: () => {},
    statePath,
    intervalMs: 10_000,
    iterations: 1,
    now: () => 0,
    log: (line) => logs.push(line),
  });

  assert.deepEqual(summary, { attempted: 1, failed: 1 });
  assert.ok(logs.every((line) => !line.includes('retrying')), logs.join('\n'));
});

test('a throwing notifier is logged, leaves that state alone, and the other entry still saves', async (t) => {
  const statePath = await tempStatePath(t);
  const bestBuyBefore = record(BEST_BUY, offer(BEST_BUY), T0);
  const centerBefore = record(POKE_CENTER, offer(POKE_CENTER), T0);
  await writeFile(statePath, JSON.stringify(stateWith(bestBuyBefore, centerBefore)));
  const logs = [];

  await poll({
    statePath,
    watchlist: [BEST_BUY, POKE_CENTER],
    fetchProduct: async (entry) => record(entry, offer(entry, { price: 169.99 }), T1),
    notifier: (change) => {
      if (change.next.url === BEST_BUY_URL) throw new Error('osascript exploded');
    },
    logs,
  });

  const state = await readState(statePath);
  assert.deepEqual(state.products[BEST_BUY_URL], bestBuyBefore);
  assert.equal(state.products[POKE_CENTER_URL].offer.price, 169.99);
  assert.ok(
    logs.some((line) => line.includes('notification failed') && line.includes('osascript exploded')),
    logs.join('\n'),
  );
});

test('a changed price ceiling re-seeds silently instead of notifying', async (t) => {
  const statePath = await tempStatePath(t);
  await writeFile(statePath, JSON.stringify(stateWith(record(BEST_BUY, offer(BEST_BUY), T0))));
  const changed = { ...BEST_BUY, maxPrice: 150 };
  const notified = [];
  const logs = [];

  await poll({
    statePath,
    watchlist: [changed],
    fetchProduct: async () => record(changed, null, T1),
    notifier: (change) => notified.push(change),
    logs,
  });

  const state = await readState(statePath);
  assert.deepEqual(notified, []);
  assert.equal(state.products[BEST_BUY_URL].maxPrice, 150);
  assert.ok(logs.some((line) => line.includes('changed')), logs.join('\n'));
});

test('a state record from before seller and maxPrice were stored still compares offers', async (t) => {
  const statePath = await tempStatePath(t);
  const previous = {
    label: BEST_BUY.label,
    name: 'Best Buy product',
    url: BEST_BUY_URL,
    checkedAt: T0,
    offer: offer(BEST_BUY),
  };
  await writeFile(statePath, JSON.stringify(stateWith(previous)));
  const notified = [];

  await poll({
    statePath,
    fetchProduct: async () => record(BEST_BUY, offer(BEST_BUY, { price: 169.99 }), T1),
    notifier: (change) => notified.push(change),
  });

  assert.equal(notified.length, 1);
  assert.equal(notified[0].next.offer.price, 169.99);
});

test('the lead check runs on its own interval, not every product cycle', async (t) => {
  const statePath = await tempStatePath(t);
  let clock = 0;
  const productChecks = [];
  const leadChecks = [];

  await runPoller({
    watchlist: [BEST_BUY],
    fetchProduct: async (entry) => {
      productChecks.push(clock);
      return record(entry, offer(entry), T0);
    },
    notifier: () => {},
    statePath,
    intervalMs: 10_000,
    leadIntervalMs: 60_000,
    leadCheck: async () => {
      leadChecks.push(clock);
    },
    iterations: 7,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    log: () => {},
  });

  assert.deepEqual(productChecks, [0, 10_000, 20_000, 30_000, 40_000, 50_000, 60_000]);
  assert.deepEqual(leadChecks, [0, 60_000]);
});

test('a failing lead check logs and does not stop the product checks', async (t) => {
  const statePath = await tempStatePath(t);
  let clock = 0;
  const productChecks = [];
  const logs = [];

  await runPoller({
    watchlist: [BEST_BUY],
    fetchProduct: async (entry) => {
      productChecks.push(clock);
      return record(entry, offer(entry), T0);
    },
    notifier: () => {},
    statePath,
    intervalMs: 10_000,
    leadIntervalMs: 60_000,
    leadCheck: async () => {
      throw new Error('nitter is down');
    },
    iterations: 3,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    log: (line) => logs.push(line),
  });

  assert.equal(productChecks.length, 3);
  assert.ok(logs.some((line) => line.includes('nitter is down')), logs.join('\n'));
});

test('a failing product fetch does not stop the lead check', async (t) => {
  const statePath = await tempStatePath(t);
  let clock = 0;
  let leadChecks = 0;
  const logs = [];

  await runPoller({
    watchlist: [BEST_BUY],
    fetchProduct: async () => {
      throw new Error('Best Buy blocked the request');
    },
    notifier: () => {},
    statePath,
    intervalMs: 10_000,
    leadIntervalMs: 60_000,
    leadCheck: async () => {
      leadChecks += 1;
    },
    iterations: 1,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    log: (line) => logs.push(line),
  });

  assert.equal(leadChecks, 1);
  assert.ok(logs.every((line) => !line.includes('retrying')), logs.join('\n'));
});

test('a state file in the old single-product shape is rejected', async (t) => {
  const statePath = await tempStatePath(t);
  await writeFile(
    statePath,
    JSON.stringify({
      name: 'Pokemon TCG: 30th Celebration Ultra-Premium Collection Day or Night',
      url: BEST_BUY_URL,
      checkedAt: T0,
      offer: null,
    }),
  );

  await assert.rejects(
    poll({
      statePath,
      fetchProduct: async () => record(BEST_BUY, null),
      notifier: () => {
        throw new Error('a rejected state file must not notify');
      },
    }),
    /watch-list state/,
  );
});
