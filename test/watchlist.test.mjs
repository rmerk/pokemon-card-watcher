import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { RETAILERS, loadWatchlist, validateWatchlist } from '../src/watchlist.mjs';

const RAW = {
  id: 'bb-etb',
  label: '30th ETB (Best Buy)',
  retailer: 'bestbuy',
  url: 'https://www.bestbuy.com/product/example/JJG2TL8XCJ/sku/6685559',
  sku: '6685559',
  seller: 'Best Buy',
  maxPrice: 49.99,
};

const NORMALIZED = {
  ...RAW,
  offerId: null,
  zipCode: null,
  minIntervalSec: null,
};

async function tempWatchlist(t, contents) {
  const dir = await mkdtemp(join(tmpdir(), 'poke-watchlist-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'products.json');
  await writeFile(path, contents);
  return path;
}

test('validateWatchlist accepts a valid list and normalizes the optional fields', () => {
  assert.deepEqual(validateWatchlist([RAW]), [NORMALIZED]);
});

test('validateWatchlist trims the string fields', () => {
  assert.deepEqual(
    validateWatchlist([
      {
        ...RAW,
        id: '  bb-etb  ',
        label: '  30th ETB (Best Buy)  ',
        retailer: '  bestbuy  ',
        url: `  ${RAW.url}  `,
        sku: '  6685559  ',
        seller: '  Best Buy  ',
      },
    ]),
    [NORMALIZED],
  );
});

test('validateWatchlist keeps the optional fields when they are set', () => {
  assert.deepEqual(
    validateWatchlist([
      {
        id: 'pc-upc-day',
        label: '30th UPC Day',
        retailer: 'pokemoncenter',
        url: 'https://www.pokemoncenter.com/product/10-10448-121',
        offerId: 'qgqvblbrgawtcmbugq4c2mjsge=',
        seller: 'Pokémon Center',
        maxPrice: 179.99,
        minIntervalSec: 25,
        zipCode: '55423',
      },
    ]),
    [
      {
        id: 'pc-upc-day',
        label: '30th UPC Day',
        retailer: 'pokemoncenter',
        url: 'https://www.pokemoncenter.com/product/10-10448-121',
        seller: 'Pokémon Center',
        maxPrice: 179.99,
        sku: null,
        offerId: 'qgqvblbrgawtcmbugq4c2mjsge=',
        zipCode: '55423',
        minIntervalSec: 25,
      },
    ],
  );
});

test('validateWatchlist accepts a null price ceiling', () => {
  assert.deepEqual(validateWatchlist([{ ...RAW, maxPrice: null }]), [
    { ...NORMALIZED, maxPrice: null },
  ]);
});

test('validateWatchlist rejects a missing or empty id', () => {
  for (const id of [undefined, '', '   ', 42]) {
    assert.throws(() => validateWatchlist([{ ...RAW, id }]), /non-empty id/);
  }
});

test('validateWatchlist rejects a missing or empty label', () => {
  for (const label of [undefined, '', '   ', 42]) {
    assert.throws(() => validateWatchlist([{ ...RAW, label }]), /label/);
  }
});

test('validateWatchlist rejects an unknown retailer', () => {
  for (const retailer of [undefined, '', 'target', 'walmart', 42]) {
    assert.throws(() => validateWatchlist([{ ...RAW, retailer }]), /retailer/);
  }
});

test('validateWatchlist rejects a url that is not http(s)', () => {
  for (const url of [undefined, '', 'not a url', 'ftp://example.com/product', 'javascript:alert(1)', 42]) {
    assert.throws(() => validateWatchlist([{ ...RAW, url }]), /url/);
  }
});

test('validateWatchlist rejects a missing or empty seller', () => {
  for (const seller of [undefined, '', '   ', 42]) {
    assert.throws(() => validateWatchlist([{ ...RAW, seller }]), /seller/);
  }
});

test('validateWatchlist treats an omitted price ceiling as null', () => {
  const { maxPrice, ...withoutMaxPrice } = RAW;
  assert.deepEqual(validateWatchlist([withoutMaxPrice]), [{ ...NORMALIZED, maxPrice: null }]);
});

test('validateWatchlist rejects a maxPrice that is not null or a positive number', () => {
  for (const maxPrice of ['179.99', 0, -1, Infinity, NaN, true]) {
    assert.throws(() => validateWatchlist([{ ...RAW, maxPrice }]), /maxPrice/);
  }
});

test('validateWatchlist requires a sku for a Best Buy entry', () => {
  assert.throws(() => validateWatchlist([{ ...RAW, sku: undefined }]), /sku/);
  assert.throws(() => validateWatchlist([{ ...RAW, sku: '   ' }]), /sku/);
});

test('validateWatchlist does not require a sku for a Pokemon Center entry', () => {
  const entry = validateWatchlist([
    {
      id: 'pc',
      label: 'PC',
      retailer: 'pokemoncenter',
      url: 'https://www.pokemoncenter.com/product/10-10448-121',
      seller: 'Pokémon Center',
      maxPrice: 179.99,
    },
  ]);
  assert.equal(entry[0].sku, null);
});

test('validateWatchlist accepts a Costco entry without a sku', () => {
  const entry = validateWatchlist([
    {
      id: 'costco',
      label: 'Costco',
      retailer: 'costco',
      url: 'https://www.costco.com/p/-/pokmon-tcg--30th-celebration-ultra-premium-collection-2-pack-day-night-bundle/4201063569',
      seller: 'Costco',
      maxPrice: 287.99,
    },
  ]);
  assert.equal(entry[0].sku, null);
});

test('validateWatchlist rejects a zipCode that is not five digits', () => {
  for (const zipCode of ['5542', '554233', 'abcde', '5542a']) {
    assert.throws(() => validateWatchlist([{ ...RAW, zipCode }]), /zipCode/);
  }
});

test('validateWatchlist rejects a minIntervalSec that is not a positive number', () => {
  for (const minIntervalSec of [0, -1, '25', Infinity, NaN]) {
    assert.throws(() => validateWatchlist([{ ...RAW, minIntervalSec }]), /minIntervalSec/);
  }
});

test('validateWatchlist rejects a duplicate id', () => {
  assert.throws(
    () => validateWatchlist([RAW, { ...RAW, label: 'Another label' }]),
    /more than one entry with id/,
  );
});

test('validateWatchlist rejects a list that is not a non-empty array', () => {
  for (const value of [null, {}, 'entry', []]) {
    assert.throws(() => validateWatchlist(value), /array|at least one entry/);
  }
  assert.throws(() => validateWatchlist([null]), /not an object/);
});

test('loadWatchlist reads and validates the file', async (t) => {
  const path = await tempWatchlist(t, JSON.stringify([RAW]));
  assert.deepEqual(await loadWatchlist(path), [NORMALIZED]);
});

test('loadWatchlist names the file for invalid JSON', async (t) => {
  const path = await tempWatchlist(t, '{');
  await assert.rejects(loadWatchlist(path), /not valid JSON/);
});

test('loadWatchlist names the file for an invalid entry', async (t) => {
  const path = await tempWatchlist(t, JSON.stringify([{}]));
  await assert.rejects(loadWatchlist(path), /non-empty id/);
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
    assert.ok(RETAILERS.includes(entry.retailer));
  }
});
