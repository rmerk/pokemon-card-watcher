import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { loadWatchlist, validateWatchlist } from '../src/watchlist.mjs';

const ENTRY = {
  label: '30th UPC Day Or Night (Best Buy)',
  url: 'https://www.bestbuy.com/product/example/JJG2TL8254',
  seller: 'Best Buy',
  maxPrice: 179.99,
};

async function tempWatchlist(t, contents) {
  const dir = await mkdtemp(join(tmpdir(), 'poke-watchlist-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'products.json');
  await writeFile(path, contents);
  return path;
}

test('validateWatchlist accepts a valid list and keeps the known fields', () => {
  assert.deepEqual(validateWatchlist([ENTRY]), [ENTRY]);
});

test('validateWatchlist trims the label, url, and seller', () => {
  assert.deepEqual(
    validateWatchlist([
      {
        ...ENTRY,
        label: '  30th UPC Day Or Night (Best Buy)  ',
        url: `  ${ENTRY.url}  `,
        seller: '  Best Buy  ',
      },
    ]),
    [ENTRY],
  );
});

test('validateWatchlist accepts a null price ceiling', () => {
  assert.deepEqual(validateWatchlist([{ ...ENTRY, maxPrice: null }]), [{ ...ENTRY, maxPrice: null }]);
});

test('validateWatchlist rejects a missing or empty label', () => {
  for (const label of [undefined, '', '   ', 42]) {
    assert.throws(() => validateWatchlist([{ ...ENTRY, label }]), /label/);
  }
});

test('validateWatchlist rejects a url that is not http(s)', () => {
  for (const url of [undefined, '', 'not a url', 'ftp://example.com/product', 'javascript:alert(1)', 42]) {
    assert.throws(() => validateWatchlist([{ ...ENTRY, url }]), /url/);
  }
});

test('validateWatchlist rejects a missing or empty seller', () => {
  for (const seller of [undefined, '', '   ', 42]) {
    assert.throws(() => validateWatchlist([{ ...ENTRY, seller }]), /seller/);
  }
});

test('validateWatchlist treats an omitted price ceiling as null', () => {
  const { maxPrice, ...withoutMaxPrice } = ENTRY;
  assert.deepEqual(validateWatchlist([withoutMaxPrice]), [{ ...ENTRY, maxPrice: null }]);
});

test('validateWatchlist rejects a maxPrice that is not null or a positive number', () => {
  for (const maxPrice of ['179.99', 0, -1, Infinity, NaN, true]) {
    assert.throws(() => validateWatchlist([{ ...ENTRY, maxPrice }]), /maxPrice/);
  }
});

test('validateWatchlist rejects a duplicate url', () => {
  assert.throws(
    () => validateWatchlist([ENTRY, { ...ENTRY, label: 'Another label' }]),
    /more than one entry/,
  );
});

test('validateWatchlist rejects a list that is not a non-empty array', () => {
  for (const value of [null, {}, 'entry', []]) {
    assert.throws(() => validateWatchlist(value), /array|at least one entry/);
  }
  assert.throws(() => validateWatchlist([null]), /not an object/);
});

test('loadWatchlist reads and validates the file', async (t) => {
  const path = await tempWatchlist(t, JSON.stringify([ENTRY]));
  assert.deepEqual(await loadWatchlist(path), [ENTRY]);
});

test('loadWatchlist names the file for invalid JSON', async (t) => {
  const path = await tempWatchlist(t, '{');
  await assert.rejects(loadWatchlist(path), /not valid JSON/);
});

test('loadWatchlist names the file for an invalid entry', async (t) => {
  const path = await tempWatchlist(t, JSON.stringify([{}]));
  await assert.rejects(loadWatchlist(path), /non-empty label/);
});

test('loadWatchlist names the file when it is missing', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'poke-watchlist-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await assert.rejects(loadWatchlist(join(dir, 'missing.json')), /Cannot read watch list/);
});

test('the repo watch list loads and validates', async () => {
  const path = fileURLToPath(new URL('../products.json', import.meta.url));
  const entries = await loadWatchlist(path);

  assert.ok(entries.length >= 1);
  for (const entry of entries) {
    assert.match(entry.url, /^https:/);
  }
});
