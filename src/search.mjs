import { readFile } from 'node:fs/promises';
import { writeJsonAtomic } from './state-file.mjs';

// A failed save keeps its record here so the next interval in this process
// does not notify the same match again.
const stateMemory = new Map();

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readSearch(value, index) {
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

  if (!Array.isArray(value.keywords)) {
    throw new Error(`${where} (${label}) needs a non-empty keywords array`);
  }
  const keywords = value.keywords.map((keyword) =>
    typeof keyword === 'string' ? keyword.trim() : '',
  );
  if (keywords.length === 0 || keywords.some((keyword) => keyword === '')) {
    throw new Error(`${where} (${label}) needs a non-empty keywords array`);
  }

  const maxPrice = value.maxPrice ?? null;
  if (
    maxPrice !== null &&
    !(typeof maxPrice === 'number' && Number.isFinite(maxPrice) && maxPrice > 0)
  ) {
    throw new Error(`${where} (${label}) has a maxPrice that is not null or a positive number`);
  }

  return { label, url: rawUrl, keywords, maxPrice };
}

export function validateSearches(value) {
  if (!Array.isArray(value)) {
    throw new Error('must be a JSON array of entries');
  }

  const entries = value.map(readSearch);
  const seen = new Set();
  for (const entry of entries) {
    if (seen.has(entry.url)) {
      throw new Error(`has more than one entry for ${entry.url}`);
    }
    seen.add(entry.url);
  }
  return entries;
}

export async function loadSearches(path) {
  let text;
  try {
    text = await readFile(path, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw new Error(`Cannot read searches ${path}: ${err.message}`);
  }

  let value;
  try {
    value = JSON.parse(text);
  } catch (err) {
    throw new Error(`Searches ${path} is not valid JSON: ${err.message}`);
  }

  try {
    return validateSearches(value);
  } catch (err) {
    throw new Error(`Searches ${path} ${err.message}`);
  }
}

function parseProduct(product, index) {
  if (!isPlainObject(product)) {
    throw new Error(`Search fetcher returned products[${index}] that is not an object`);
  }
  if (typeof product.title !== 'string') {
    throw new Error(`Search fetcher returned products[${index}].title that is not a string`);
  }
  if (
    product.price !== null &&
    !(typeof product.price === 'number' && Number.isFinite(product.price))
  ) {
    throw new Error(
      `Search fetcher returned products[${index}].price that is not null or a finite number`,
    );
  }
  if (typeof product.url !== 'string') {
    throw new Error(`Search fetcher returned products[${index}].url that is not a string`);
  }
  return { title: product.title, price: product.price, url: product.url };
}

export function parseSearchProducts(payload) {
  if (payload?.ok !== true) {
    throw new Error(`Search fetcher reported failure: ${payload?.error ?? 'unknown error'}`);
  }
  if (!Array.isArray(payload.products)) {
    throw new Error('Search fetcher returned products that are not an array');
  }
  return payload.products.map(parseProduct);
}

export function selectMatches(products, { keywords, maxPrice = null }) {
  const needles = keywords.map((keyword) => keyword.toLowerCase());
  const hasMaxPrice = maxPrice !== null && maxPrice !== undefined;

  return products.filter((product) => {
    const title = product.title.toLowerCase();
    if (!needles.every((needle) => title.includes(needle))) return false;
    if (!hasMaxPrice) return true;
    return (
      typeof product.price === 'number' && Number.isFinite(product.price) && product.price <= maxPrice
    );
  });
}

function isMatch(value) {
  return (
    isPlainObject(value) &&
    typeof value.title === 'string' &&
    (value.price === null || (typeof value.price === 'number' && Number.isFinite(value.price))) &&
    typeof value.url === 'string'
  );
}

function isSearchRecord(value) {
  return (
    isPlainObject(value) &&
    typeof value.label === 'string' &&
    typeof value.checkedAt === 'string' &&
    !Number.isNaN(Date.parse(value.checkedAt)) &&
    Array.isArray(value.keywords) &&
    value.keywords.every((keyword) => typeof keyword === 'string') &&
    (value.maxPrice === null || (typeof value.maxPrice === 'number' && Number.isFinite(value.maxPrice))) &&
    Array.isArray(value.matches) &&
    value.matches.every(isMatch) &&
    (value.seen === undefined ||
      (Array.isArray(value.seen) && value.seen.every((url) => typeof url === 'string')))
  );
}

function isStateFile(value) {
  return (
    isPlainObject(value) &&
    isPlainObject(value.searches) &&
    Object.values(value.searches).every(isSearchRecord)
  );
}

function mergeMemory(path, disk) {
  const memory = stateMemory.get(path);
  const merged = { ...disk };
  if (memory !== undefined) {
    for (const [url, record] of Object.entries(memory)) {
      const onDisk = merged[url];
      if (onDisk === undefined || Date.parse(record.checkedAt) >= Date.parse(onDisk.checkedAt)) {
        merged[url] = record;
      }
    }
  }
  stateMemory.set(path, merged);
  return merged;
}

async function loadState(path) {
  let text;
  try {
    text = await readFile(path, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return mergeMemory(path, {});
    throw err;
  }

  let value;
  try {
    value = JSON.parse(text);
  } catch (err) {
    throw new Error(
      `Search state ${path} is not valid JSON: ${err.message}. ` +
        'Fix or delete it; it was not overwritten.',
    );
  }
  if (!isStateFile(value)) {
    throw new Error(
      `Search state ${path} does not hold search state. ` +
        'Fix or delete it; it was not overwritten.',
    );
  }
  return mergeMemory(path, value.searches);
}

function sameKeywords(a, b) {
  return a.length === b.length && a.every((keyword, index) => keyword === b[index]);
}

export async function runSearchFeed({
  searches,
  fetchProducts,
  notifier,
  statePath,
  log = console.log,
  now = () => new Date(),
}) {
  const state = await loadState(statePath);
  let failed = false;

  for (const entry of searches) {
    let products;
    try {
      products = await fetchProducts(entry);
    } catch (err) {
      failed = true;
      log(`Search fetch failed for ${entry.label}: ${err?.message ?? err}`);
      continue;
    }

    const checkedAt = now();
    const matches = selectMatches(products, entry);
    const previous = state[entry.url];
    const changed =
      previous !== undefined &&
      (!sameKeywords(previous.keywords, entry.keywords) || previous.maxPrice !== entry.maxPrice);

    if (products.length === 0) {
      if (previous === undefined) {
        log(
          `Search page for ${entry.label} returned no cards. ` +
            'Waiting for a non-empty render to seed.',
        );
      } else {
        log(`Search page for ${entry.label} returned no cards. Keeping its previous matches.`);
      }
      continue;
    }

    let seen;
    if (previous === undefined) {
      log(`No search state for ${entry.label}. Seeding it from this check without a notification.`);
      seen = matches.map((match) => match.url);
    } else if (changed) {
      log(`Search entry for ${entry.label} changed. Re-seeding it without a notification.`);
      seen = matches.map((match) => match.url);
    } else {
      // A URL in the saved matches was already seen, even if an older or
      // hand-edited record has a seen list that omits it.
      const seenUrls = new Set([
        ...(previous.seen ?? []),
        ...previous.matches.map((match) => match.url),
      ]);
      let notifyFailed = false;
      for (const product of matches) {
        if (seenUrls.has(product.url)) continue;
        try {
          await notifier({ checkedAt, entry, product });
        } catch (err) {
          failed = true;
          notifyFailed = true;
          log(`search notification failed for ${entry.label}: ${err?.message ?? err}`);
          break;
        }
        seenUrls.add(product.url);
      }
      if (notifyFailed) continue;
      seen = [...seenUrls];
    }

    state[entry.url] = {
      label: entry.label,
      checkedAt: checkedAt.toISOString(),
      keywords: entry.keywords,
      maxPrice: entry.maxPrice,
      matches,
      seen,
    };
    try {
      await writeJsonAtomic(statePath, { searches: state });
    } catch (err) {
      failed = true;
      log(`Search state save failed for ${entry.label}: ${err?.message ?? err}`);
    }
  }

  return { failed };
}
