import { readFile } from 'node:fs/promises';

export const RETAILERS = Object.freeze(['bestbuy', 'costco', 'pokemoncenter']);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function readEntry(value, index) {
  const where = `entry ${index}`;
  if (!isPlainObject(value)) {
    throw new Error(`${where} is not an object`);
  }

  const id = readString(value.id);
  if (id === '') {
    throw new Error(`${where} needs a non-empty id`);
  }

  const label = readString(value.label);
  if (label === '') {
    throw new Error(`${where} (${id}) needs a non-empty label`);
  }

  const retailer = readString(value.retailer);
  if (!RETAILERS.includes(retailer)) {
    throw new Error(`${where} (${id}) needs a retailer, one of ${RETAILERS.join(', ')}`);
  }

  const rawUrl = readString(value.url);
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error(`${where} (${id}) has a url that is not an http(s) URL`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`${where} (${id}) has a url that is not an http(s) URL`);
  }

  const seller = readString(value.seller);
  if (seller === '') {
    throw new Error(`${where} (${id}) needs a non-empty seller`);
  }

  const maxPrice = value.maxPrice ?? null;
  if (
    maxPrice !== null &&
    !(typeof maxPrice === 'number' && Number.isFinite(maxPrice) && maxPrice > 0)
  ) {
    throw new Error(`${where} (${id}) has a maxPrice that is not null or a positive number`);
  }

  // The buy-box check addresses a SKU, so a Best Buy watch cannot run without one.
  const sku = readString(value.sku);
  if (retailer === 'bestbuy' && sku === '') {
    throw new Error(`${where} (${id}) needs a sku for retailer bestbuy`);
  }

  const zipCode = readString(value.zipCode);
  if (zipCode !== '' && !/^\d{5}$/.test(zipCode)) {
    throw new Error(`${where} (${id}) has a zipCode that is not five digits`);
  }

  const minIntervalSec = value.minIntervalSec ?? null;
  if (
    minIntervalSec !== null &&
    !(typeof minIntervalSec === 'number' && Number.isFinite(minIntervalSec) && minIntervalSec > 0)
  ) {
    throw new Error(`${where} (${id}) has a minIntervalSec that is not a positive number`);
  }

  return {
    id,
    label,
    retailer,
    url: rawUrl,
    seller,
    maxPrice,
    sku: sku === '' ? null : sku,
    offerId: readString(value.offerId) || null,
    zipCode: zipCode === '' ? null : zipCode,
    minIntervalSec,
  };
}

export function validateWatchlist(value) {
  if (!Array.isArray(value)) {
    throw new Error('must be a JSON array of entries');
  }
  if (value.length === 0) {
    throw new Error('must hold at least one entry');
  }

  const entries = value.map(readEntry);
  const seen = new Set();
  for (const entry of entries) {
    if (seen.has(entry.id)) {
      throw new Error(`has more than one entry with id ${entry.id}`);
    }
    seen.add(entry.id);
  }
  return entries;
}

export async function loadWatchlist(path) {
  let text;
  try {
    text = await readFile(path, 'utf8');
  } catch (err) {
    throw new Error(`Cannot read watch list ${path}: ${err.message}`);
  }

  let value;
  try {
    value = JSON.parse(text);
  } catch (err) {
    throw new Error(`Watch list ${path} is not valid JSON: ${err.message}`);
  }

  try {
    return validateWatchlist(value);
  } catch (err) {
    throw new Error(`Watch list ${path} ${err.message}`);
  }
}
