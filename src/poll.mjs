import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { readConfig } from './config.mjs';
import { parseLeadPosts, runLeadFeed } from './leads.mjs';
import { makeLeadNotifier, makeNotifier } from './notify.mjs';
import { parseSnapshot, selectOffer } from './product.mjs';
import { loadWatchlist } from './watchlist.mjs';

const execFileAsync = promisify(execFile);
const BASE_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 300_000;

function isOffer(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (value.sku === null || typeof value.sku === 'string') &&
    (value.price === null || (typeof value.price === 'number' && Number.isFinite(value.price))) &&
    (value.availability === null || typeof value.availability === 'string') &&
    (value.seller === null || typeof value.seller === 'string')
  );
}

function isProductState(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    typeof value.label === 'string' &&
    typeof value.name === 'string' &&
    typeof value.url === 'string' &&
    typeof value.checkedAt === 'string' &&
    (value.offer === null || isOffer(value.offer))
  );
}

function isState(value) {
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
  if (!isState(value)) {
    throw new Error(`State file ${path} does not hold watch-list state. Fix or delete it.`);
  }
  return value;
}

async function saveState(path, state) {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(tmp, JSON.stringify(state, null, 2) + '\n');
  await rename(tmp, path);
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

  for (let i = 0; i < iterations; i++) {
    const isLast = i + 1 >= iterations;

    for (const entry of watchlist) {
      const retry = retryAt.get(entry.url);
      if (retry !== undefined && now() < retry) continue;

      let next;
      try {
        next = await fetchProduct(entry);
      } catch (err) {
        const count = (failures.get(entry.url) ?? 0) + 1;
        failures.set(entry.url, count);
        const waitMs = backoffMs(count);
        retryAt.set(entry.url, now() + waitMs);
        log(`fetch failed for ${entry.label}: ${err?.message ?? err} (retrying in ${waitMs / 1000}s)`);
        continue;
      }

      failures.delete(entry.url);
      retryAt.delete(entry.url);

      const previous = state.products[entry.url];
      if (previous === undefined) {
        log(`No state for ${entry.label}. Seeding it from this check without a notification.`);
      } else if (offerChanged(previous.offer, next.offer)) {
        await notifier({ previous, next });
      }

      state.products[entry.url] = next;
      await saveState(statePath, state);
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

    if (!isLast) await sleep(intervalMs);
  }
}

async function runFetcher({ pythonPath, fetcherPath, argument, timeoutMs }) {
  let result;
  try {
    result = await execFileAsync(pythonPath, [fetcherPath, argument], {
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024,
    });
  } catch (err) {
    let detail = err.message;
    if (typeof err.stdout === 'string' && err.stdout.trim() !== '') {
      try {
        const payload = JSON.parse(err.stdout);
        if (typeof payload?.error === 'string' && payload.error !== '') detail = payload.error;
      } catch {}
    }
    throw new Error(detail);
  }

  try {
    return JSON.parse(result.stdout);
  } catch {
    const printed = result.stdout.trim().slice(0, 200);
    throw new Error(`Fetcher printed something that is not JSON: ${printed}`);
  }
}

export async function main() {
  const config = readConfig();
  const once = process.argv.includes('--once');
  const watchlist = await loadWatchlist(config.watchlistPath);

  const fetchProduct = async (entry) => {
    const payload = await runFetcher({
      pythonPath: config.pythonPath,
      fetcherPath: config.fetcherPath,
      argument: entry.url,
      timeoutMs: config.fetcherTimeoutSec * 1000,
    });
    const snapshot = parseSnapshot(payload, { url: entry.url, now: new Date() });
    const offer = selectOffer(snapshot.offers, {
      seller: entry.seller,
      maxPrice: entry.maxPrice,
    });
    return {
      label: entry.label,
      name: snapshot.name,
      url: snapshot.url,
      checkedAt: snapshot.checkedAt,
      offer,
    };
  };

  const fetchPosts = async () =>
    parseLeadPosts(
      await runFetcher({
        pythonPath: config.pythonPath,
        fetcherPath: 'fetcher/fetch_leads.py',
        argument: config.leadsUrl,
        timeoutMs: config.fetcherTimeoutSec * 1000,
      }),
    );

  const notifyLead = makeLeadNotifier({ macNotify: config.macNotify });
  const leadCheck = config.leadsEnabled
    ? () =>
        runLeadFeed({
          fetchPosts,
          notifier: notifyLead,
          statePath: config.leadsStatePath,
          keywords: config.leadsKeywords,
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

  await runPoller({
    watchlist,
    fetchProduct,
    notifier: makeNotifier({ macNotify: config.macNotify }),
    statePath: config.statePath,
    intervalMs: config.intervalSec * 1000,
    leadCheck,
    leadIntervalMs: config.leadsIntervalSec * 1000,
    iterations: once ? 1 : Infinity,
  });
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
