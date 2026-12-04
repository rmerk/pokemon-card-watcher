import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  loadSearches,
  parseSearchProducts,
  runSearchFeed,
  selectMatches,
  validateSearches,
} from '../src/search.mjs';

const SEARCH_URL = 'https://www.costco.com/s?keyword=pokemon+30th+celebration';
const SEARCH = {
  label: 'Costco 30th Celebration',
  url: SEARCH_URL,
  keywords: ['30th'],
  maxPrice: 179.99,
};
const CHECKED_AT = new Date('2026-12-04T10:00:00.000Z');

function product(title, price, url) {
  return { title, price, url };
}

const UPC = product(
  'Pokemon TCG 30th Celebration Ultra-Premium Collection',
  179.99,
  'https://www.costco.com/pokemon-tcg-30th-celebration.product.100123.html',
);
const ETB = product(
  'Pokemon TCG 30th Celebration Elite Trainer Box',
  49.99,
  'https://www.costco.com/pokemon-tcg-30th-celebration-elite-trainer-box.product.100456.html',
);
const PUZZLE = product(
  'Pokemon 30th Anniversary Puzzle',
  349.97,
  'https://www.costco.com/pokemon-30th-anniversary-puzzle.product.100789.html',
);
const GIFT_CARD = product(
  'Nintendo eShop Gift Card',
  179.99,
  'https://www.costco.com/nintendo-eshop-gift-card.product.100999.html',
);

async function tempStatePath(t) {
  const dir = await mkdtemp(join(tmpdir(), 'poke-search-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, 'searches.json');
}

async function readState(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

function record(matches, overrides = {}) {
  return {
    label: SEARCH.label,
    checkedAt: '2026-12-03T10:00:00.000Z',
    keywords: ['30th'],
    maxPrice: 179.99,
    matches,
    ...overrides,
  };
}

function feed({ statePath, products, notifier = () => {}, searches = [SEARCH], logs = [] }) {
  return runSearchFeed({
    searches,
    fetchProducts: async () => products,
    notifier,
    statePath,
    log: (line) => logs.push(line),
    now: () => CHECKED_AT,
  });
}

test('parseSearchProducts accepts an empty product list', () => {
  assert.deepEqual(parseSearchProducts({ ok: true, products: [] }), []);
});

test('parseSearchProducts rejects a failed payload with the fetcher error', () => {
  assert.throws(
    () => parseSearchProducts({ ok: false, error: 'search page did not load' }),
    /search page did not load/,
  );
  assert.throws(() => parseSearchProducts(null), /failure/);
});

test('parseSearchProducts rejects products that are not an array', () => {
  assert.throws(() => parseSearchProducts({ ok: true, products: null }), /products/);
  assert.throws(() => parseSearchProducts({ ok: true, products: {} }), /products/);
});

test('parseSearchProducts rejects a bad field and names the product index', () => {
  const valid = { title: 'Product', price: 179.99, url: 'https://example.com/p/1' };

  assert.throws(() => parseSearchProducts({ ok: true, products: [null] }), /products\[0\]/);
  assert.throws(
    () => parseSearchProducts({ ok: true, products: [valid, { ...valid, title: 1 }] }),
    /products\[1\]\.title/,
  );
  for (const price of ['179.99', Infinity, NaN, undefined]) {
    assert.throws(
      () => parseSearchProducts({ ok: true, products: [{ ...valid, price }] }),
      /products\[0\]\.price/,
    );
  }
  assert.throws(
    () => parseSearchProducts({ ok: true, products: [{ ...valid, url: 1 }] }),
    /products\[0\]\.url/,
  );
});

test('parseSearchProducts keeps a null price', () => {
  const valid = { title: 'Product', price: null, url: 'https://example.com/p/1' };

  assert.deepEqual(parseSearchProducts({ ok: true, products: [valid] }), [valid]);
});

test('selectMatches requires every keyword and the price ceiling', () => {
  assert.deepEqual(selectMatches([UPC, ETB, PUZZLE, GIFT_CARD], SEARCH), [UPC, ETB]);
});

test('selectMatches matches keywords ignoring case', () => {
  const upper = { ...UPC, title: 'POKEMON TCG 30TH CELEBRATION ULTRA-PREMIUM COLLECTION' };

  assert.deepEqual(selectMatches([upper], SEARCH), [upper]);
  assert.deepEqual(selectMatches([UPC], { keywords: ['30TH', 'pokemon'], maxPrice: null }), [UPC]);
});

test('selectMatches requires every keyword, not just one', () => {
  assert.deepEqual(selectMatches([UPC], { keywords: ['30th', 'elite'], maxPrice: null }), []);
});

test('selectMatches accepts a price at the ceiling and rejects one above it', () => {
  assert.deepEqual(selectMatches([UPC], SEARCH), [UPC]);
  assert.deepEqual(selectMatches([{ ...UPC, price: 180 }], SEARCH), []);
});

test('selectMatches accepts a null price only when no ceiling is set', () => {
  const unknown = { ...UPC, price: null };

  assert.deepEqual(selectMatches([unknown], { keywords: ['30th'], maxPrice: null }), [unknown]);
  assert.deepEqual(selectMatches([unknown], SEARCH), []);
});

test('selectMatches keeps page order', () => {
  assert.deepEqual(selectMatches([ETB, UPC], SEARCH), [ETB, UPC]);
});

test('validateSearches accepts a valid list and trims label, url, and keywords', () => {
  assert.deepEqual(
    validateSearches([
      {
        ...SEARCH,
        label: '  Costco 30th Celebration  ',
        url: `  ${SEARCH_URL}  `,
        keywords: ['  30th  '],
      },
    ]),
    [SEARCH],
  );
});

test('validateSearches accepts a null or omitted price ceiling', () => {
  const { maxPrice, ...withoutMaxPrice } = SEARCH;

  assert.deepEqual(validateSearches([{ ...SEARCH, maxPrice: null }]), [
    { ...SEARCH, maxPrice: null },
  ]);
  assert.deepEqual(validateSearches([withoutMaxPrice]), [{ ...SEARCH, maxPrice: null }]);
});

test('validateSearches rejects a missing or empty label', () => {
  for (const label of [undefined, '', '   ', 42]) {
    assert.throws(() => validateSearches([{ ...SEARCH, label }]), /label/);
  }
});

test('validateSearches rejects a url that is not http(s)', () => {
  for (const url of [undefined, '', 'not a url', 'ftp://example.com/search', 42]) {
    assert.throws(() => validateSearches([{ ...SEARCH, url }]), /url/);
  }
});

test('validateSearches rejects an empty or non-string keyword list', () => {
  for (const keywords of [undefined, [], '30th', ['30th', ''], ['30th', 42]]) {
    assert.throws(() => validateSearches([{ ...SEARCH, keywords }]), /keywords/);
  }
});

test('validateSearches rejects a maxPrice that is not null or a positive number', () => {
  for (const maxPrice of ['179.99', 0, -1, Infinity, NaN, true]) {
    assert.throws(() => validateSearches([{ ...SEARCH, maxPrice }]), /maxPrice/);
  }
});

test('validateSearches rejects a duplicate url', () => {
  assert.throws(
    () => validateSearches([SEARCH, { ...SEARCH, label: 'Another label' }]),
    /more than one entry/,
  );
});

test('validateSearches accepts an empty list and rejects a non-array', () => {
  assert.deepEqual(validateSearches([]), []);
  for (const value of [null, {}, 'entry']) {
    assert.throws(() => validateSearches(value), /array/);
  }
});

test('loadSearches treats a missing file as an empty list', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'poke-search-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  assert.deepEqual(await loadSearches(join(dir, 'missing.json')), []);
});

test('loadSearches names the file for invalid JSON and an invalid entry', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'poke-search-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'searches.json');

  await writeFile(path, '{');
  await assert.rejects(loadSearches(path), /not valid JSON/);

  await writeFile(path, JSON.stringify([{}]));
  await assert.rejects(loadSearches(path), /non-empty label/);
});

test('the repo searches.json loads and holds the Costco entry', async () => {
  const path = fileURLToPath(new URL('../searches.json', import.meta.url));

  assert.deepEqual(await loadSearches(path), [SEARCH]);
});

test('the first check of a search seeds it silently and saves the record', async (t) => {
  const statePath = await tempStatePath(t);
  const notified = [];
  const logs = [];

  await feed({
    statePath,
    products: [UPC, PUZZLE, GIFT_CARD],
    notifier: (match) => notified.push(match),
    logs,
  });

  assert.deepEqual(notified, []);
  assert.deepEqual(await readState(statePath), {
    searches: {
      [SEARCH_URL]: {
        label: SEARCH.label,
        checkedAt: CHECKED_AT.toISOString(),
        keywords: ['30th'],
        maxPrice: 179.99,
        matches: [UPC],
        seen: [UPC.url],
      },
    },
  });
  assert.ok(logs.some((line) => line.includes('Seeding')), logs.join('\n'));
});

test('an empty first render creates no record, and the next render seeds silently', async (t) => {
  const statePath = await tempStatePath(t);
  const notified = [];
  const logs = [];

  await feed({ statePath, products: [], notifier: (match) => notified.push(match), logs });

  await assert.rejects(readFile(statePath), /ENOENT/);
  assert.ok(
    logs.some((line) => line.includes('Waiting for a non-empty render to seed')),
    logs.join('\n'),
  );

  await feed({ statePath, products: [UPC], notifier: (match) => notified.push(match), logs });

  assert.deepEqual(notified, []);
  assert.deepEqual((await readState(statePath)).searches[SEARCH_URL].matches, [UPC]);
});

test('a match that was not in the previous record notifies once', async (t) => {
  const statePath = await tempStatePath(t);
  await writeFile(statePath, JSON.stringify({ searches: { [SEARCH_URL]: record([UPC]) } }));
  const notified = [];

  await feed({
    statePath,
    products: [UPC, ETB],
    notifier: (match) => notified.push(match),
  });

  assert.deepEqual(notified, [{ checkedAt: CHECKED_AT, entry: SEARCH, product: ETB }]);
  assert.deepEqual((await readState(statePath)).searches[SEARCH_URL].matches, [UPC, ETB]);
});

test('a match already in the previous record stays silent on the next run', async (t) => {
  const statePath = await tempStatePath(t);
  await writeFile(
    statePath,
    JSON.stringify({ searches: { [SEARCH_URL]: record([UPC, ETB]) } }),
  );
  const notified = [];

  await feed({ statePath, products: [UPC, ETB], notifier: (match) => notified.push(match) });

  assert.deepEqual(notified, []);
  assert.deepEqual(
    (await readState(statePath)).searches[SEARCH_URL].seen,
    [UPC.url, ETB.url],
    'an old record without seen derives it from its matches',
  );
});

test('a match that disappears is dropped without a notification', async (t) => {
  const statePath = await tempStatePath(t);
  await writeFile(
    statePath,
    JSON.stringify({ searches: { [SEARCH_URL]: record([UPC, ETB]) } }),
  );
  const notified = [];

  await feed({ statePath, products: [UPC], notifier: (match) => notified.push(match) });

  assert.deepEqual(notified, []);
  assert.deepEqual((await readState(statePath)).searches[SEARCH_URL].matches, [UPC]);
});

test('a blank search render keeps the previous matches and does not re-notify', async (t) => {
  const statePath = await tempStatePath(t);
  await writeFile(
    statePath,
    JSON.stringify({ searches: { [SEARCH_URL]: record([UPC, ETB]) } }),
  );
  const notified = [];
  const logs = [];

  await feed({ statePath, products: [], notifier: (match) => notified.push(match), logs });
  const afterBlank = (await readState(statePath)).searches[SEARCH_URL];
  await feed({
    statePath,
    products: [UPC, ETB],
    notifier: (match) => notified.push(match),
    logs,
  });

  assert.deepEqual(notified, []);
  assert.deepEqual(afterBlank.matches, [UPC, ETB]);
  assert.ok(
    logs.some((line) => /no cards/i.test(line) && /keeping/i.test(line)),
    logs.join('\n'),
  );
});

test('a failed search fetch logs, leaves the record, and does not notify', async (t) => {
  const statePath = await tempStatePath(t);
  const before = JSON.stringify({ searches: { [SEARCH_URL]: record([UPC]) } }, null, 2) + '\n';
  await writeFile(statePath, before);
  const logs = [];
  const notified = [];

  await runSearchFeed({
    searches: [SEARCH],
    fetchProducts: async () => {
      throw new Error('search page reports no match');
    },
    notifier: (match) => notified.push(match),
    statePath,
    log: (line) => logs.push(line),
    now: () => CHECKED_AT,
  });

  assert.equal(await readFile(statePath, 'utf8'), before);
  assert.deepEqual(notified, []);
  assert.ok(logs.some((line) => line.includes('search page reports no match')), logs.join('\n'));
});

test('runSearchFeed reports a failed fetch instead of throwing', async (t) => {
  const statePath = await tempStatePath(t);
  const result = await runSearchFeed({
    searches: [SEARCH],
    fetchProducts: async () => {
      throw new Error('search page is a bot challenge');
    },
    notifier: () => {},
    statePath,
    log: () => {},
    now: () => CHECKED_AT,
  });

  assert.equal(result?.failed, true);
});

test('runSearchFeed reports a failed notification', async (t) => {
  const statePath = await tempStatePath(t);
  await writeFile(statePath, JSON.stringify({ searches: { [SEARCH_URL]: record([UPC]) } }));
  const result = await runSearchFeed({
    searches: [SEARCH],
    fetchProducts: async () => [UPC, ETB],
    notifier: async () => {
      throw new Error('notification failed');
    },
    statePath,
    log: () => {},
    now: () => CHECKED_AT,
  });

  assert.equal(result?.failed, true);
});

test('runSearchFeed reports a failed state save', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'poke-search-'));
  const statePath = join(dir, 'searches.json');
  await writeFile(statePath, JSON.stringify({ searches: { [SEARCH_URL]: record([UPC]) } }));
  t.after(async () => {
    await chmod(dir, 0o700);
    await rm(dir, { recursive: true, force: true });
  });
  await chmod(dir, 0o500);

  const result = await runSearchFeed({
    searches: [SEARCH],
    fetchProducts: async () => [UPC, ETB],
    notifier: () => {},
    statePath,
    log: () => {},
    now: () => CHECKED_AT,
  });

  assert.equal(result?.failed, true);
});

test('one failed search entry leaves its record alone while the other entry saves', async (t) => {
  const statePath = await tempStatePath(t);
  const other = { ...SEARCH, label: 'Other search', url: 'https://example.com/search?q=30th' };
  const before = record([UPC]);
  await writeFile(statePath, JSON.stringify({ searches: { [SEARCH_URL]: before } }));
  const notified = [];

  await runSearchFeed({
    searches: [SEARCH, other],
    fetchProducts: async (entry) => {
      if (entry.url === SEARCH_URL) throw new Error('Costco blocked the request');
      return [ETB];
    },
    notifier: (match) => notified.push(match),
    statePath,
    log: () => {},
    now: () => CHECKED_AT,
  });

  const state = await readState(statePath);
  assert.deepEqual(state.searches[SEARCH_URL], before);
  assert.deepEqual(state.searches[other.url].matches, [ETB]);
  assert.deepEqual(notified, []);
});

test('a changed keyword list re-seeds the entry without notifying', async (t) => {
  const statePath = await tempStatePath(t);
  await writeFile(statePath, JSON.stringify({ searches: { [SEARCH_URL]: record([UPC]) } }));
  const changed = { ...SEARCH, keywords: ['30th', 'elite'] };
  const notified = [];
  const logs = [];

  await runSearchFeed({
    searches: [changed],
    fetchProducts: async () => [UPC, ETB],
    notifier: (match) => notified.push(match),
    statePath,
    log: (line) => logs.push(line),
    now: () => CHECKED_AT,
  });

  assert.deepEqual(notified, []);
  const saved = (await readState(statePath)).searches[SEARCH_URL];
  assert.deepEqual(saved.keywords, ['30th', 'elite']);
  assert.deepEqual(saved.matches, [ETB]);
  assert.ok(logs.some((line) => line.includes('changed')), logs.join('\n'));
});

test('a changed price ceiling re-seeds the entry without notifying', async (t) => {
  const statePath = await tempStatePath(t);
  await writeFile(statePath, JSON.stringify({ searches: { [SEARCH_URL]: record([UPC]) } }));
  const changed = { ...SEARCH, maxPrice: 100 };
  const notified = [];

  await runSearchFeed({
    searches: [changed],
    fetchProducts: async () => [UPC, ETB],
    notifier: (match) => notified.push(match),
    statePath,
    log: () => {},
    now: () => CHECKED_AT,
  });

  assert.deepEqual(notified, []);
  const saved = (await readState(statePath)).searches[SEARCH_URL];
  assert.equal(saved.maxPrice, 100);
  assert.deepEqual(saved.matches, [ETB]);
});

test('a seen list that omits a URL in matches does not re-notify it', async (t) => {
  const statePath = await tempStatePath(t);
  await writeFile(
    statePath,
    JSON.stringify({ searches: { [SEARCH_URL]: record([UPC], { seen: [] }) } }),
  );
  const notified = [];

  await feed({ statePath, products: [UPC], notifier: (match) => notified.push(match) });

  assert.deepEqual(notified, []);
  const saved = (await readState(statePath)).searches[SEARCH_URL];
  assert.deepEqual(saved.seen, [UPC.url]);
});

test('a changed config with a zero-card render does not save an empty generation', async (t) => {
  const statePath = await tempStatePath(t);
  await writeFile(statePath, JSON.stringify({ searches: { [SEARCH_URL]: record([UPC]) } }));
  const changed = { ...SEARCH, maxPrice: 200 };
  const logs = [];

  await runSearchFeed({
    searches: [changed],
    fetchProducts: async () => [],
    notifier: () => {},
    statePath,
    log: (line) => logs.push(line),
    now: () => CHECKED_AT,
  });

  const kept = (await readState(statePath)).searches[SEARCH_URL];
  assert.deepEqual(kept.matches, [UPC], 'a zero-card render replaced the saved matches');
  assert.equal(kept.maxPrice, SEARCH.maxPrice, 'a zero-card render replaced the saved config');
  assert.ok(logs.some((line) => line.includes('no cards')), logs.join('\n'));

  const notified = [];
  await runSearchFeed({
    searches: [changed],
    fetchProducts: async () => [UPC],
    notifier: (match) => notified.push(match),
    statePath,
    log: () => {},
    now: () => CHECKED_AT,
  });

  assert.deepEqual(notified, []);
  const saved = (await readState(statePath)).searches[SEARCH_URL];
  assert.equal(saved.maxPrice, 200);
  assert.deepEqual(saved.seen, [UPC.url]);
});

test('a corrupt search state file fails loudly and is left untouched', async (t) => {
  const statePath = await tempStatePath(t);
  const corrupt = '{';
  await writeFile(statePath, corrupt);
  const before = await readFile(statePath);
  const notified = [];

  await assert.rejects(
    feed({ statePath, products: [UPC], notifier: (match) => notified.push(match) }),
    (err) => {
      assert.ok(err.message.includes(statePath), err.message);
      assert.match(err.message, /not valid JSON/i);
      assert.match(err.message, /fix or delete/i);
      assert.match(err.message, /not overwritten/i);
      return true;
    },
  );

  assert.deepEqual(notified, []);
  assert.ok((await readFile(statePath)).equals(before), 'the corrupt search state was overwritten');
});

test('a search state file with the wrong shape fails loudly and is left untouched', async (t) => {
  const statePath = await tempStatePath(t);
  const corrupt = JSON.stringify({ searches: { [SEARCH_URL]: 'not a record' } });
  await writeFile(statePath, corrupt);
  const before = await readFile(statePath);
  const notified = [];

  await assert.rejects(
    feed({ statePath, products: [UPC], notifier: (match) => notified.push(match) }),
    (err) => {
      assert.ok(err.message.includes(statePath), err.message);
      assert.match(err.message, /does not hold search state/i);
      assert.match(err.message, /fix or delete/i);
      assert.match(err.message, /not overwritten/i);
      return true;
    },
  );

  assert.deepEqual(notified, []);
  assert.ok((await readFile(statePath)).equals(before), 'the corrupt search state was overwritten');
});

test('a failed search-state save does not re-notify the same match', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'poke-search-'));
  const statePath = join(dir, 'searches.json');
  await writeFile(statePath, JSON.stringify({ searches: { [SEARCH_URL]: record([UPC]) } }));
  t.after(async () => {
    await chmod(dir, 0o700);
    await rm(dir, { recursive: true, force: true });
  });
  const notified = [];
  const run = () =>
    runSearchFeed({
      searches: [SEARCH],
      fetchProducts: async () => [UPC, ETB],
      notifier: (match) => notified.push(match),
      statePath,
      log: () => {},
      now: () => CHECKED_AT,
    });

  await chmod(dir, 0o500);
  const first = await run();
  assert.equal(first.failed, true);
  assert.equal(notified.length, 0, 'a failed save must not notify');

  await chmod(dir, 0o700);
  const second = await run();
  assert.equal(second.failed, false);
  assert.equal(notified.length, 1);
  assert.equal(notified[0].product.url, ETB.url);
});
