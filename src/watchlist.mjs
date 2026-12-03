import { readFile } from 'node:fs/promises';

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readEntry(value, index) {
  const where = `entry ${index}`;
  if (!isPlainObject(value)) {
    throw new Error(`${where} is not an object`);
  }

  const label = typeof value.label === 'string' ? value.label.trim() : '';
  if (label === '') {
    throw new Error(`${where} needs a non-empty label`);
  }

  const rawUrl = typeof value.url === 'string' ? value.url.trim() : '';
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error(`${where} (${label}) has a url that is not an http(s) URL`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`${where} (${label}) has a url that is not an http(s) URL`);
  }

  const seller = typeof value.seller === 'string' ? value.seller.trim() : '';
  if (seller === '') {
    throw new Error(`${where} (${label}) needs a non-empty seller`);
  }

  const maxPrice = value.maxPrice ?? null;
  if (
    maxPrice !== null &&
    !(typeof maxPrice === 'number' && Number.isFinite(maxPrice) && maxPrice > 0)
  ) {
    throw new Error(`${where} (${label}) has a maxPrice that is not null or a positive number`);
  }

  return { label, url: rawUrl, seller, maxPrice };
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
    if (seen.has(entry.url)) {
      throw new Error(`has more than one entry for ${entry.url}`);
    }
    seen.add(entry.url);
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
