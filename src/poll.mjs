import { access, readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { readConfig } from './config.mjs';
import { makeProductFetcher, runFetcher } from './fetcher.mjs';
import { makeLiveTexter } from './imessage.mjs';
import { parseLeadPosts, runLeadFeed } from './leads.mjs';
import { makeLeadNotifier, makeNotifier } from './notify.mjs';
import { parseOffer } from './product.mjs';
import { writeJsonAtomic } from './state-file.mjs';
import { loadWatchlist } from './watchlist.mjs';

const BASE_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 300_000;

function isProductState(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  if (
    typeof value.label !== 'string' ||
    typeof value.name !== 'string' ||
    typeof value.url !== 'string' ||
    typeof value.checkedAt !== 'string' ||
    Number.isNaN(Date.parse(value.checkedAt))
  ) {
    return false;
  }
  if (value.seller !== undefined && typeof value.seller !== 'string') return false;
  if (
    value.maxPrice !== undefined &&
    value.maxPrice !== null &&
    !(typeof value.maxPrice === 'number' && Number.isFinite(value.maxPrice))
  ) {
    return false;
  }
  if (value.offer === null) return true;
  try {
    parseOffer(value.offer, 0);
    return true;
  } catch {
    return false;
  }
}

function isProductStateFile(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const products = value.products;
  if (products === null || typeof products !== 'object' || Array.isArray(products)) return false;
  return Object.entries(products).every(
    ([url, product]) => isProductState(product) && product.url === url,
  );
}

async function loadState(path) {
  let text;
  try {
    text = await readFile(path, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return { products: {} };
    throw new Error(`Cannot read state file ${path}: ${err.message}`);
  }

  let value;
  try {
    value = JSON.parse(text);
  } catch (err) {
    throw new Error(`State file ${path} is not valid JSON: ${err.message}. Fix or delete it.`);
  }
  if (!isProductStateFile(value)) {
    throw new Error(`State file ${path} does not hold watch-list state. Fix or delete it.`);
  }
  return value;
}

function backoffMs(failures) {
  return Math.min(BASE_BACKOFF_MS * 2 ** (failures - 1), MAX_BACKOFF_MS);
}

function offerChanged(previous, next) {
  if (previous === null && next === null) return false;
  if (previous === null || next === null) return true;
  return previous.price !== next.price || previous.availability !== next.availability;
}

export async function runPoller({
  watchlist,
  fetchProduct,
  notifier,
  statePath,
  intervalMs,
  leadCheck = null,
  leadIntervalMs = 0,
  iterations = Infinity,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = () => Date.now(),
  log = console.log,
}) {
  const state = await loadState(statePath);
  const failures = new Map();
  const retryAt = new Map();
  let lastLeadAt = -Infinity;
  let attempted = 0;
  let failed = 0;

  for (let i = 0; i < iterations; i++) {
    const cycleStart = now();
    const isLast = i + 1 >= iterations;

    for (const entry of watchlist) {
      const retry = retryAt.get(entry.url);
      if (retry !== undefined && now() < retry) continue;

      attempted += 1;
      let next;
      try {
        next = await fetchProduct(entry);
      } catch (err) {
        failed += 1;
        const count = (failures.get(entry.url) ?? 0) + 1;
        failures.set(entry.url, count);
        const waitMs = backoffMs(count);
        retryAt.set(entry.url, now() + waitMs);
        const retry = isLast ? '' : ` (retrying in ${waitMs / 1000}s)`;
        log(`fetch failed for ${entry.label}: ${err?.message ?? err}${retry}`);
        continue;
      }

      failures.delete(entry.url);
      retryAt.delete(entry.url);

      const previous = state.products[entry.url];
      const entryChanged =
        previous !== undefined &&
        ((previous.seller !== undefined && previous.seller !== entry.seller) ||
          (previous.maxPrice !== undefined && previous.maxPrice !== entry.maxPrice));

      if (previous === undefined) {
        log(`No state for ${entry.label}. Seeding it from this check without a notification.`);
      } else if (entryChanged) {
        log(`Watch entry for ${entry.label} changed. Re-seeding it without a notification.`);
      } else if (offerChanged(previous.offer, next.offer)) {
        try {
          await notifier({ previous, next });
        } catch (err) {
          log(`notification failed for ${entry.label}: ${err?.message ?? err}`);
          continue;
        }
      }

      state.products[entry.url] = next;
      await writeJsonAtomic(statePath, state);
    }

    if (leadCheck !== null) {
      const at = now();
      if (at - lastLeadAt >= leadIntervalMs) {
        try {
          await leadCheck();
        } catch (err) {
          log(`lead check failed: ${err?.message ?? err}`);
        }
        lastLeadAt = now();
      }
    }

    if (!isLast) {
      const elapsed = now() - cycleStart;
      await sleep(Math.max(0, intervalMs - elapsed));
    }
  }

  return { attempted, failed };
}

async function requireFile(label, path) {
  try {
    await access(path);
  } catch {
    throw new Error(`Cannot find ${label} at ${path}`);
  }
}

export async function main() {
  const config = readConfig();
  const once = process.argv.includes('--once');
  const watchlist = await loadWatchlist(config.watchlistPath);

  await requireFile('the Python interpreter', config.pythonPath);
  await requireFile('the product fetcher', config.fetcherPath);
  if (config.leadsEnabled) await requireFile('the lead fetcher', config.leadsFetcherPath);

  const fetchProduct = makeProductFetcher({
    runFetcher,
    pythonPath: config.pythonPath,
    fetcherPath: config.fetcherPath,
    timeoutMs: config.fetcherTimeoutSec * 1000,
  });

  const fetchPosts = async () =>
    parseLeadPosts(
      await runFetcher({
        pythonPath: config.pythonPath,
        fetcherPath: config.leadsFetcherPath,
        url: config.leadsUrl,
        timeoutMs: config.fetcherTimeoutSec * 1000,
      }),
    );

  const notifyLead = makeLeadNotifier({ macNotify: config.macNotify });
  const leadNotified = new Set();
  const leadCheck = config.leadsEnabled
    ? () =>
        runLeadFeed({
          fetchPosts,
          notifier: notifyLead,
          statePath: config.leadsStatePath,
          keywords: config.leadsKeywords,
          notified: leadNotified,
        })
    : null;

  console.log(
    `Watching ${watchlist.length} entries every ${config.intervalSec}s (state ${config.statePath})`,
  );
  for (const entry of watchlist) {
    const ceiling = entry.maxPrice === null ? 'no ceiling' : `max $${entry.maxPrice}`;
    console.log(`  ${entry.label}: ${entry.url} (${entry.seller}, ${ceiling})`);
  }
  if (config.leadsEnabled) {
    console.log(
      `Lead feed: ${config.leadsKeywords.join(', ')} every ${config.leadsIntervalSec}s from ` +
        `${config.leadsUrl} (state ${config.leadsStatePath})`,
    );
  } else {
    console.log('Lead feed disabled.');
  }

  const notifyChange = makeNotifier({ macNotify: config.macNotify });
  const textLive = makeLiveTexter({ to: config.imessageTo });

  const summary = await runPoller({
    watchlist,
    fetchProduct,
    notifier: async (change) => {
      await notifyChange(change);
      textLive(change);
    },
    statePath: config.statePath,
    intervalMs: config.intervalSec * 1000,
    leadCheck,
    leadIntervalMs: config.leadsIntervalSec * 1000,
    iterations: once ? 1 : Infinity,
  });

  if (once && summary.attempted > 0 && summary.failed === summary.attempted) {
    throw new Error('Every product check failed');
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
