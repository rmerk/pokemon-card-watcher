import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { makeProductFetcher, runFetcher } from '../src/fetcher.mjs';

async function fakeFetcher(t, source) {
  const dir = await mkdtemp(join(tmpdir(), 'poke-fetcher-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'fake-fetcher.mjs');
  await writeFile(path, source);
  return path;
}

function options(fetcherPath) {
  return {
    pythonPath: process.execPath,
    fetcherPath,
    url: 'https://example.com/product',
    timeoutMs: 10_000,
  };
}

test('runFetcher parses the JSON line the fetcher prints', async (t) => {
  const fetcherPath = await fakeFetcher(
    t,
    'console.log(JSON.stringify({ ok: true, name: "Product", offers: [] }));',
  );

  assert.deepEqual(await runFetcher(options(fetcherPath)), {
    ok: true,
    name: 'Product',
    offers: [],
  });
});

test('runFetcher uses the JSON error a failed fetcher prints', async (t) => {
  const fetcherPath = await fakeFetcher(
    t,
    'console.log(JSON.stringify({ ok: false, error: "Best Buy blocked the request" })); process.exitCode = 1;',
  );

  await assert.rejects(runFetcher(options(fetcherPath)), /Best Buy blocked the request/);
});

test('runFetcher rejects a failed fetcher that printed no JSON', async (t) => {
  const fetcherPath = await fakeFetcher(t, 'console.error("boom"); process.exitCode = 1;');

  await assert.rejects(runFetcher(options(fetcherPath)), /boom/);
});

test('runFetcher rejects output that is not JSON', async (t) => {
  const fetcherPath = await fakeFetcher(t, 'console.log("not json");');

  await assert.rejects(runFetcher(options(fetcherPath)), /not JSON/);
});

test('makeProductFetcher selects the entry seller under its ceiling and builds the state record', async () => {
  const payload = {
    ok: true,
    name: 'Product',
    offers: [
      { sku: 'm1', price: 99, availability: 'https://schema.org/InStock', seller: 'WeTheHobby' },
      { sku: 'b1', price: 189.99, availability: 'https://schema.org/InStock', seller: 'Best Buy' },
      { sku: 'b2', price: 179.99, availability: 'https://schema.org/OutOfStock', seller: 'Best Buy' },
    ],
  };
  const now = new Date('2026-12-03T10:00:00.000Z');
  const fetchProduct = makeProductFetcher({
    runFetcher: async ({ url }) => {
      assert.equal(url, 'https://example.com/product');
      return payload;
    },
    pythonPath: 'python',
    fetcherPath: 'fetcher.py',
    timeoutMs: 1000,
    now: () => now,
  });

  assert.deepEqual(
    await fetchProduct({
      label: 'Product',
      url: 'https://example.com/product',
      seller: 'Best Buy',
      maxPrice: 179.99,
    }),
    {
      label: 'Product',
      name: 'Product',
      url: 'https://example.com/product',
      seller: 'Best Buy',
      maxPrice: 179.99,
      checkedAt: '2026-12-03T10:00:00.000Z',
      offer: payload.offers[2],
    },
  );
});
