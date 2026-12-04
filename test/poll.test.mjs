import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runLeadFeed } from '../src/leads.mjs';
import { notifyFor, runPoller } from '../src/poll.mjs';
import { AVAILABILITY } from '../src/product.mjs';
import { runSearchFeed } from '../src/search.mjs';

const WATCH = {
  id: 'pc-upc-day',
  label: '30th UPC Day (Pokemon Center)',
  retailer: 'pokemoncenter',
  url: 'https://www.pokemoncenter.com/product/10-10448-121',
  seller: 'Pokémon Center',
  maxPrice: 179.99,
};

const SEARCH = {
  label: 'Costco 30th Celebration',
  url: 'https://www.costco.com/s?keyword=pokemon+30th+celebration',
  keywords: ['30th'],
  maxPrice: 179.99,
};

function observation(overrides = {}) {
  return {
    id: WATCH.id,
    label: WATCH.label,
    retailer: WATCH.retailer,
    url: WATCH.url,
    availability: AVAILABILITY.OUT_OF_STOCK,
    display: 'NOT_AVAILABLE',
    evidence: '_availability.state=NOT_AVAILABLE',
    price: 179.99,
    name: 'Pokemon TCG: 30th Celebration Ultra-Premium Collection',
    seller: WATCH.seller,
    maxPrice: WATCH.maxPrice,
    checkedAt: '2026-12-04T10:00:00Z',
    latencyMs: 210,
    cached: false,
    ...overrides,
  };
}

async function tempState(t, contents) {
  const dir = await mkdtemp(join(tmpdir(), 'poke-state-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'products.json');
  if (contents !== undefined) await writeFile(path, contents);
  return path;
}

// Replays one observation per tick, in order.
function scriptedObserve(sequence) {
  let i = 0;
  return async () => {
    const value = sequence[Math.min(i, sequence.length - 1)];
    i += 1;
    if (value instanceof Error) throw value;
    return value;
  };
}

async function run({ statePath, sequence, iterations = sequence.length, notifier = async () => {}, leadCheck }) {
  return runPoller({
    watchlist: [WATCH],
    observe: scriptedObserve(sequence),
    notifier,
    statePath,
    tickMs: 1,
    iterations,
    blindAlertAfter: 3,
    leadCheck,
    sleep: async () => {},
    now: () => 0,
    log: () => {},
  });
}

test('notifyFor reports the buyable edge as live', () => {
  assert.equal(
    notifyFor('became_buyable', observation(), observation({ availability: AVAILABILITY.IN_STOCK })),
    'live',
  );
});

test('notifyFor reports losing buyability as gone', () => {
  assert.equal(
    notifyFor('stopped_being_buyable', observation({ availability: AVAILABILITY.IN_STOCK }), observation()),
    'gone',
  );
});

test('notifyFor ignores a change that involves a blind state', () => {
  const blind = observation({ availability: AVAILABILITY.CHALLENGE });
  assert.equal(notifyFor('availability_changed', observation(), blind), null);
  assert.equal(notifyFor('availability_changed', blind, observation()), null);
});

test('notifyFor stays quiet for a plain change to a non-buyable state', () => {
  assert.equal(
    notifyFor('availability_changed', observation(), observation({ availability: AVAILABILITY.UNAVAILABLE })),
    null,
  );
});

test('notifyFor reports a price change while buyable', () => {
  const buyable = observation({ availability: AVAILABILITY.IN_STOCK, price: 179.99 });
  const cheaper = observation({ availability: AVAILABILITY.IN_STOCK, price: 169.99 });
  assert.equal(notifyFor('price_changed', buyable, cheaper), 'changed');
});

test('notifyFor stays quiet for a seed and for unchanged', () => {
  assert.equal(notifyFor('seeded', undefined, observation()), null);
  assert.equal(notifyFor('unchanged', observation(), observation()), null);
});

test('a marketplace-only page after out of stock does not notify', async (t) => {
  const statePath = await tempState(t);
  const changes = [];
  const sequence = [
    observation({ availability: AVAILABILITY.OUT_OF_STOCK }),
    observation({ availability: AVAILABILITY.IN_STOCK, price: null }),
  ];

  await run({ statePath, sequence, notifier: async (c) => changes.push(c) });

  assert.equal(changes.length, 0);
});

test('a price change above the ceiling does not notify', async (t) => {
  const statePath = await tempState(t);
  const changes = [];
  const sequence = [
    observation({ availability: AVAILABILITY.IN_STOCK, price: 250 }),
    observation({ availability: AVAILABILITY.IN_STOCK, price: 300 }),
  ];

  await run({ statePath, sequence, notifier: async (c) => changes.push(c) });

  assert.equal(changes.length, 0);
});

test('a buyable offer that goes blind does not report gone', async (t) => {
  const statePath = await tempState(t);
  const changes = [];
  const sequence = [
    observation({ availability: AVAILABILITY.IN_STOCK, price: 179.99 }),
    observation({ availability: AVAILABILITY.CHALLENGE, price: null }),
  ];

  await run({ statePath, sequence, notifier: async (c) => changes.push(c) });

  assert.equal(changes.length, 0);
});

test('a buyable offer that goes out of stock still reports gone', async (t) => {
  const statePath = await tempState(t);
  const changes = [];
  const sequence = [
    observation({ availability: AVAILABILITY.IN_STOCK, price: 179.99 }),
    observation({ availability: AVAILABILITY.OUT_OF_STOCK, price: 179.99 }),
  ];

  await run({ statePath, sequence, notifier: async (c) => changes.push(c) });

  assert.equal(changes.length, 1);
  assert.equal(changes[0].kind, 'gone');
});

test('the first check seeds the state file without notifying', async (t) => {
  const statePath = await tempState(t);
  const changes = [];

  await run({ statePath, sequence: [observation()], notifier: async (c) => changes.push(c) });

  assert.equal(changes.length, 0);
  const saved = JSON.parse(await readFile(statePath, 'utf8'));
  assert.equal(saved.version, 2);
  assert.equal(saved.watches[WATCH.id].availability, AVAILABILITY.OUT_OF_STOCK);
});

test('a transition to buyable notifies exactly once', async (t) => {
  const statePath = await tempState(t);
  const changes = [];
  const sequence = [
    observation(),
    observation({ availability: AVAILABILITY.IN_STOCK, evidence: 'state=AVAILABLE' }),
    observation({ availability: AVAILABILITY.IN_STOCK, evidence: 'state=AVAILABLE' }),
  ];

  await run({ statePath, sequence, notifier: async (c) => changes.push(c) });

  assert.equal(changes.length, 1);
  assert.equal(changes[0].kind, 'live');
  assert.equal(changes[0].next.availability, AVAILABILITY.IN_STOCK);
});

test('a price change while already buyable notifies as changed', async (t) => {
  const statePath = await tempState(t);
  const changes = [];
  const sequence = [
    observation({ availability: AVAILABILITY.IN_STOCK, price: 179.99 }),
    observation({ availability: AVAILABILITY.IN_STOCK, price: 169.99 }),
  ];

  await run({ statePath, sequence, notifier: async (c) => changes.push(c) });

  assert.equal(changes.length, 1);
  assert.equal(changes[0].kind, 'changed');
});

test('an unchanged observation does not notify', async (t) => {
  const statePath = await tempState(t);
  const changes = [];
  await run({
    statePath,
    sequence: [observation(), observation(), observation()],
    notifier: async (c) => changes.push(c),
  });
  assert.equal(changes.length, 0);
});

test('an observe that throws becomes an error observation and keeps the loop alive', async (t) => {
  const statePath = await tempState(t);
  const changes = [];
  const sequence = [
    observation(),
    new Error('daemon went away'),
    observation({ availability: AVAILABILITY.IN_STOCK }),
  ];

  const summary = await run({ statePath, sequence, notifier: async (c) => changes.push(c) });

  assert.equal(summary.attempted, 3);
  assert.equal(summary.failed, 1);
  assert.ok(changes.some((c) => c.next.availability === AVAILABILITY.IN_STOCK));
});

test('an unreadable watch alerts once after the blind threshold', async (t) => {
  const statePath = await tempState(t);
  const changes = [];
  const blind = observation({ availability: AVAILABILITY.CHALLENGE, price: null });

  await run({ statePath, sequence: [blind, blind, blind, blind, blind], notifier: async (c) => changes.push(c) });

  const blindAlerts = changes.filter((c) => c.kind === 'blind');
  assert.equal(blindAlerts.length, 1);
});

test('sight returning resets the blind streak', async (t) => {
  const statePath = await tempState(t);
  const changes = [];
  const blind = observation({ availability: AVAILABILITY.CHALLENGE, price: null });
  const sequence = [blind, blind, observation(), blind, blind];

  await run({ statePath, sequence, notifier: async (c) => changes.push(c) });

  assert.equal(changes.filter((c) => c.kind === 'blind').length, 0);
});

test('the lead check runs once per tick', async (t) => {
  const statePath = await tempState(t);
  let calls = 0;
  await run({
    statePath,
    sequence: [observation(), observation(), observation()],
    leadCheck: async () => {
      calls += 1;
    },
  });
  assert.equal(calls, 3);
});

test('a failing lead check does not stop the poller', async (t) => {
  const statePath = await tempState(t);
  const summary = await run({
    statePath,
    sequence: [observation(), observation()],
    leadCheck: async () => {
      throw new Error('nitter is down');
    },
  });
  assert.equal(summary.attempted, 2);
});

test('state from an older layout is reseeded rather than rejected', async (t) => {
  const statePath = await tempState(t, JSON.stringify({ products: {} }));
  const changes = [];
  await run({ statePath, sequence: [observation()], notifier: async (c) => changes.push(c) });

  assert.equal(changes.length, 0);
  const saved = JSON.parse(await readFile(statePath, 'utf8'));
  assert.equal(saved.version, 2);
});

test('a state file that is not JSON is a hard error', async (t) => {
  const statePath = await tempState(t, '{');
  await assert.rejects(run({ statePath, sequence: [observation()] }), /not valid JSON/);
});

test('state is only written when something changed', async (t) => {
  const statePath = await tempState(t);
  await run({ statePath, sequence: [observation()] });
  const first = await readFile(statePath, 'utf8');

  const after = new Date(Date.parse('2030-01-01T00:00:00Z'));
  await runPoller({
    watchlist: [WATCH],
    observe: async () => observation({ checkedAt: after.toISOString() }),
    notifier: async () => {},
    statePath,
    tickMs: 1,
    iterations: 3,
    sleep: async () => {},
    now: () => 0,
    log: () => {},
  });

  assert.equal(await readFile(statePath, 'utf8'), first);
});

test('a watch id of __proto__ keeps its own saved state', async (t) => {
  const protoWatch = { ...WATCH, id: '__proto__', label: 'Proto Watch (Pokemon Center)' };
  const stored = observation({
    id: protoWatch.id,
    label: protoWatch.label,
    availability: AVAILABILITY.OUT_OF_STOCK,
  });
  const statePath = await tempState(
    t,
    JSON.stringify({ version: 2, watches: { [protoWatch.id]: stored } }),
  );
  const changes = [];
  const runOnce = () =>
    runPoller({
      watchlist: [protoWatch],
      observe: async () =>
        observation({
          id: protoWatch.id,
          label: protoWatch.label,
          availability: AVAILABILITY.IN_STOCK,
          display: 'AVAILABLE',
        }),
      notifier: async (change) => changes.push(change),
      statePath,
      tickMs: 1,
      iterations: 1,
      blindAlertAfter: 3,
      sleep: async () => {},
      now: () => 0,
      log: () => {},
    });

  await runOnce();
  assert.equal(changes.length, 1, 'the first run must alert once');

  const saved = JSON.parse(await readFile(statePath, 'utf8'));
  assert.equal(Object.hasOwn(saved.watches, protoWatch.id), true, 'the entry was not saved');
  assert.equal(saved.watches[protoWatch.id].availability, AVAILABILITY.IN_STOCK);

  await runOnce();
  assert.equal(changes.length, 1, 'the saved state must prevent a second alert');
});

test('the search check runs on its own interval, not every product cycle', async (t) => {
  const statePath = await tempState(t);
  let clock = 0;
  const productChecks = [];
  const searchChecks = [];

  await runPoller({
    watchlist: [WATCH],
    observe: async () => {
      productChecks.push(clock);
      return observation();
    },
    notifier: async () => {},
    statePath,
    tickMs: 10_000,
    searchIntervalMs: 60_000,
    searchCheck: async () => {
      searchChecks.push(clock);
    },
    iterations: 7,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    log: () => {},
  });

  assert.deepEqual(productChecks, [0, 10_000, 20_000, 30_000, 40_000, 50_000, 60_000]);
  assert.deepEqual(searchChecks, [0, 60_000]);
});

test('a failing search check logs and does not stop the product or lead checks', async (t) => {
  const statePath = await tempState(t);
  let clock = 0;
  let leadChecks = 0;
  const productChecks = [];
  const logs = [];

  await runPoller({
    watchlist: [WATCH],
    observe: async () => {
      productChecks.push(clock);
      return observation();
    },
    notifier: async () => {},
    statePath,
    tickMs: 10_000,
    searchIntervalMs: 10_000,
    searchCheck: async () => {
      throw new Error('Costco blocked the search page');
    },
    leadCheck: async () => {
      leadChecks += 1;
    },
    iterations: 3,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    log: (line) => logs.push(line),
  });

  assert.equal(productChecks.length, 3);
  assert.equal(leadChecks, 3);
  assert.ok(
    logs.some((line) => line.includes('search check failed: Costco blocked the search page')),
    logs.join('\n'),
  );
});

test('a failed search check is reported in the run summary', async (t) => {
  const statePath = await tempState(t);

  const summary = await runPoller({
    watchlist: [WATCH],
    observe: async () => observation(),
    notifier: async () => {},
    statePath,
    tickMs: 1,
    searchIntervalMs: 0,
    searchCheck: async () => {
      throw new Error('Costco blocked the search page');
    },
    iterations: 1,
    sleep: async () => {},
    now: () => 0,
    log: () => {},
  });

  assert.equal(summary.feedFailed, true);
});

test('a failed lead check is reported in the run summary', async (t) => {
  const statePath = await tempState(t);

  const summary = await runPoller({
    watchlist: [WATCH],
    observe: async () => observation(),
    notifier: async () => {},
    statePath,
    tickMs: 1,
    leadCheck: async () => {
      throw new Error('nitter is down');
    },
    iterations: 1,
    sleep: async () => {},
    now: () => 0,
    log: () => {},
  });

  assert.equal(summary.feedFailed, true);
});

test('a clean run reports no feed failure', async (t) => {
  const statePath = await tempState(t);

  const summary = await runPoller({
    watchlist: [WATCH],
    observe: async () => observation(),
    notifier: async () => {},
    statePath,
    tickMs: 1,
    searchIntervalMs: 0,
    searchCheck: async () => {},
    leadCheck: async () => {},
    iterations: 1,
    sleep: async () => {},
    now: () => 0,
    log: () => {},
  });

  assert.equal(summary.feedFailed, false);
});

test('a failed search feed propagates through runPoller as feedFailed', async (t) => {
  const statePath = await tempState(t);
  const searchStatePath = join(statePath, '..', 'searches.json');
  let feedResult;

  const summary = await runPoller({
    watchlist: [WATCH],
    observe: async () => observation(),
    notifier: async () => {},
    statePath,
    tickMs: 1,
    searchIntervalMs: 0,
    searchCheck: async () => {
      feedResult = await runSearchFeed({
        searches: [SEARCH],
        fetchProducts: async () => {
          throw new Error('search page is a bot challenge');
        },
        notifier: async () => {},
        statePath: searchStatePath,
        log: () => {},
      });
      if (feedResult?.failed === true) throw new Error('search feed failed');
    },
    iterations: 1,
    sleep: async () => {},
    now: () => 0,
    log: () => {},
  });

  assert.equal(feedResult?.failed, true);
  assert.equal(summary.feedFailed, true);
});

test('a failed lead feed propagates through runPoller as feedFailed', async (t) => {
  const statePath = await tempState(t);
  const leadStatePath = join(statePath, '..', 'leads.json');
  let feedResult;

  const summary = await runPoller({
    watchlist: [WATCH],
    observe: async () => observation(),
    notifier: async () => {},
    statePath,
    tickMs: 1,
    leadCheck: async () => {
      feedResult = await runLeadFeed({
        fetchPosts: async () => {
          throw new Error('nitter is down');
        },
        notifier: async () => {},
        statePath: leadStatePath,
        keywords: ['target'],
        log: () => {},
      });
      if (feedResult?.failed === true) throw new Error('lead feed failed');
    },
    iterations: 1,
    sleep: async () => {},
    now: () => 0,
    log: () => {},
  });

  assert.equal(feedResult?.failed, true);
  assert.equal(summary.feedFailed, true);
});

test('the search check runs after the product entries and before the lead check', async (t) => {
  const statePath = await tempState(t);
  const order = [];

  await runPoller({
    watchlist: [WATCH],
    observe: async () => {
      order.push('product');
      return observation();
    },
    notifier: async () => {},
    statePath,
    tickMs: 10_000,
    searchIntervalMs: 10_000,
    searchCheck: async () => {
      order.push('search');
    },
    leadCheck: async () => {
      order.push('lead');
    },
    iterations: 1,
    now: () => 0,
    sleep: async () => {},
    log: () => {},
  });

  assert.deepEqual(order, ['product', 'search', 'lead']);
});
