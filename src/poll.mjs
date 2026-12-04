import { access, readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { readConfig } from './config.mjs';
import { startDaemon } from './daemon-client.mjs';
import { makeLeadTexter, makeLiveTexter, makeSearchTexter } from './imessage.mjs';
import { parseLeadPosts, runLeadFeed } from './leads.mjs';
import { makeLeadNotifier, makeNotifier, makeSearchNotifier } from './notify.mjs';
import { AVAILABILITY, isBlind, isBuyable, parseObservation, transition } from './product.mjs';
import { loadSearches, parseSearchProducts, runSearchFeed } from './search.mjs';
import { writeJsonAtomic } from './state-file.mjs';
import { loadWatchlist } from './watchlist.mjs';

const STATE_VERSION = 2;

function isObservationState(value, id) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  try {
    parseObservation(value, { id });
    return true;
  } catch {
    return false;
  }
}

function isStateFile(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  if (value.version !== STATE_VERSION) return false;
  const watches = value.watches;
  if (watches === null || typeof watches !== 'object' || Array.isArray(watches)) return false;
  return Object.entries(watches).every(([id, entry]) => isObservationState(entry, id));
}

async function loadState(path, log) {
  let text;
  try {
    text = await readFile(path, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return { version: STATE_VERSION, watches: {} };
    throw new Error(`Cannot read state file ${path}: ${err.message}`);
  }

  let value;
  try {
    value = JSON.parse(text);
  } catch (err) {
    throw new Error(`State file ${path} is not valid JSON: ${err.message}. Fix or delete it.`);
  }
  if (!isStateFile(value)) {
    log(`State file ${path} is from an older layout. Reseeding it.`);
    return { version: STATE_VERSION, watches: {} };
  }
  return value;
}

// Decide whether a transition deserves the user's attention. A change alerts
// only when the next observation is buyable, so marketplace, above-ceiling,
// and in-store-only noise stays quiet. A blind next state is not a gone; the
// blind streak owns it. The next live offer after that gap alerts again, which
// is a deliberate safety choice.
export function notifyFor(kind, previous, next) {
  if (kind === 'became_buyable') return 'live';
  if (kind === 'stopped_being_buyable') return isBlind(next) ? null : 'gone';
  if (kind === 'availability_changed') {
    if (isBlind(next) || isBlind(previous)) return null;
    return isBuyable(next) ? 'changed' : null;
  }
  if (kind === 'price_changed') return isBuyable(next) ? 'changed' : null;
  return null;
}

function errorObservation(watch, err) {
  return {
    id: watch.id,
    label: watch.label,
    retailer: watch.retailer,
    url: watch.url,
    availability: AVAILABILITY.ERROR,
    display: null,
    evidence: String(err?.message ?? err),
    price: null,
    name: null,
    seller: watch.seller,
    maxPrice: watch.maxPrice,
    checkedAt: new Date().toISOString(),
    latencyMs: null,
    cached: false,
  };
}

export async function runPoller({
  watchlist,
  observe,
  notifier,
  statePath,
  tickMs,
  iterations = Infinity,
  blindAlertAfter = 5,
  searchCheck = null,
  searchIntervalMs = 0,
  leadCheck = null,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = () => Date.now(),
  log = console.log,
}) {
  const state = await loadState(statePath, log);
  const blindStreak = new Map();
  const blindAlerted = new Set();
  let lastSearchAt = -Infinity;
  let attempted = 0;
  let failed = 0;
  let feedFailed = false;

  for (let i = 0; i < iterations; i++) {
    const cycleStart = now();
    const isLast = i + 1 >= iterations;
    let dirty = false;

    const results = await Promise.all(
      watchlist.map(async (watch) => {
        try {
          return { watch, observation: parseObservation(await observe(watch), { id: watch.id }) };
        } catch (err) {
          return { watch, observation: errorObservation(watch, err) };
        }
      }),
    );

    for (const { watch, observation } of results) {
      attempted += 1;
      if (observation.availability === AVAILABILITY.ERROR) failed += 1;

      const previous = state.watches[watch.id];
      const kind = transition(previous, observation);

      if (kind === 'seeded') {
        log(`No state for ${watch.label}. Seeding it from this check without a notification.`);
      }

      const notify = notifyFor(kind, previous, observation);
      if (notify !== null) {
        try {
          await notifier({ previous, next: observation, kind: notify });
        } catch (err) {
          log(`notification failed for ${watch.label}: ${err?.message ?? err}`);
        }
      }

      // Blind streaks get one alert, then stay quiet until sight returns.
      if (isBlind(observation)) {
        const streak = (blindStreak.get(watch.id) ?? 0) + 1;
        blindStreak.set(watch.id, streak);
        if (streak === blindAlertAfter && !blindAlerted.has(watch.id)) {
          blindAlerted.add(watch.id);
          try {
            await notifier({ previous, next: observation, kind: 'blind' });
          } catch (err) {
            log(`blind alert failed for ${watch.label}: ${err?.message ?? err}`);
          }
        }
      } else {
        blindStreak.set(watch.id, 0);
        blindAlerted.delete(watch.id);
      }

      if (kind !== 'unchanged') {
        state.watches[watch.id] = observation;
        dirty = true;
      }
    }

    if (dirty) await writeJsonAtomic(statePath, state);

    if (searchCheck !== null) {
      const at = now();
      if (at - lastSearchAt >= searchIntervalMs) {
        try {
          await searchCheck();
        } catch (err) {
          feedFailed = true;
          log(`search check failed: ${err?.message ?? err}`);
        }
        lastSearchAt = now();
      }
    }

    if (leadCheck !== null) {
      try {
        await leadCheck();
      } catch (err) {
        feedFailed = true;
        log(`lead check failed: ${err?.message ?? err}`);
      }
    }

    if (!isLast) {
      const elapsed = now() - cycleStart;
      await sleep(Math.max(0, tickMs - elapsed));
    }
  }

  return { attempted, failed, feedFailed };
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
  const searchFeed = { entries: [], error: null, missing: false };
  if (config.searchesEnabled) {
    try {
      await access(config.searchesPath);
    } catch (err) {
      if (err.code === 'ENOENT') searchFeed.missing = true;
    }
    try {
      searchFeed.entries = await loadSearches(config.searchesPath);
    } catch (err) {
      searchFeed.error = err;
    }
  }

  await requireFile('the Python interpreter', config.pythonPath);
  await requireFile('the daemon', config.daemonPath);

  const watches = watchlist.map((entry) => ({
    ...entry,
    zipCode: entry.zipCode ?? config.zipCode,
  }));

  const daemon = startDaemon({
    pythonPath: config.pythonPath,
    scriptPath: config.daemonPath,
    timeoutMs: config.daemonTimeoutSec * 1000,
    log: console.log,
  });

  // launchd stops the job with SIGTERM. Close the browser before exiting,
  // because a killed session holds the CloakBrowser seat for minutes and the
  // hold that comes next needs it.
  let stopping = false;
  const stop = async (signal) => {
    if (stopping) return;
    stopping = true;
    console.log(`received ${signal}, closing the browser`);
    await daemon.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void stop('SIGTERM'));
  process.on('SIGINT', () => void stop('SIGINT'));

  const notifyChange = makeNotifier({ macNotify: config.macNotify });
  const textLive = makeLiveTexter({ to: config.imessageTo });
  const notifySearch = makeSearchNotifier({ macNotify: config.macNotify });
  const textSearch = makeSearchTexter({ to: config.imessageTo });
  const notifyLead = makeLeadNotifier({ macNotify: config.macNotify });
  const textLead = makeLeadTexter({ to: config.imessageTo, enabled: config.imessageLeads });

  console.log(
    `Watching ${watches.length} entries every ${config.tickMs}ms (state ${config.statePath})`,
  );
  for (const entry of watches) {
    const ceiling = entry.maxPrice === null ? 'no ceiling' : `max $${entry.maxPrice}`;
    const target = entry.sku ?? entry.offerId ?? '';
    console.log(`  ${entry.label}: ${entry.retailer} ${target} (${ceiling})`);
  }

  if (!config.searchesEnabled) {
    console.log('Search feed disabled.');
  } else if (searchFeed.error !== null) {
    console.log(`Search feed is broken: ${searchFeed.error.message}`);
    console.log(
      `  Fix or remove ${config.searchesPath} and restart to enable the search feed. ` +
        'The product watches keep running.',
    );
  } else if (searchFeed.missing) {
    console.log(
      `Search feed: ${config.searchesPath} is missing. ` +
        'Create it with a JSON array of entries to enable the feed.',
    );
  } else if (searchFeed.entries.length === 0) {
    console.log(`Search feed: ${config.searchesPath} has no entries.`);
  } else {
    console.log(
      `Search feed: ${searchFeed.entries.length} entries every ${config.searchesIntervalSec}s ` +
        `(state ${config.searchesStatePath})`,
    );
    for (const entry of searchFeed.entries) {
      const ceiling = entry.maxPrice === null ? 'no ceiling' : `max $${entry.maxPrice}`;
      console.log(`  ${entry.label}: ${entry.url} (${entry.keywords.join(', ')}, ${ceiling})`);
    }
  }

  const leadNotified = new Set();
  let lastLeadAt = -Infinity;
  const leadCheck = config.leadsEnabled
    ? async () => {
        if (Date.now() - lastLeadAt < config.leadsIntervalSec * 1000) return;
        lastLeadAt = Date.now();
        const result = await runLeadFeed({
          fetchPosts: async () => parseLeadPosts({ ok: true, posts: await daemon.leads(config.leadsUrl) }),
          notifier: async (lead) => {
            await notifyLead(lead);
            textLead(lead);
          },
          statePath: config.leadsStatePath,
          keywords: config.leadsKeywords,
          notified: leadNotified,
        });
        if (result.failed) throw new Error('lead feed failed');
      }
    : null;

  const searchCheck =
    config.searchesEnabled && searchFeed.error === null && searchFeed.entries.length > 0
      ? async () => {
          const result = await runSearchFeed({
            searches: searchFeed.entries,
            fetchProducts: async (entry) =>
              parseSearchProducts({ ok: true, products: await daemon.search(entry.url) }),
            notifier: async (match) => {
              await notifySearch(match);
              textSearch(match);
            },
            statePath: config.searchesStatePath,
          });
          if (result.failed) throw new Error('search feed failed');
        }
      : null;

  try {
    const summary = await runPoller({
      watchlist: watches,
      observe: (watch) => daemon.observe(watch),
      notifier: async (change) => {
        await notifyChange(change);
        if (change.kind === 'live') textLive(change);
      },
      statePath: config.statePath,
      tickMs: config.tickMs,
      blindAlertAfter: config.blindAlertAfter,
      iterations: once ? 1 : Infinity,
      searchCheck,
      searchIntervalMs: config.searchesIntervalSec * 1000,
      leadCheck,
      log: console.log,
    });

    if (once && summary.attempted > 0 && summary.failed === summary.attempted) {
      throw new Error('Every product check failed');
    }
    if (once && summary.feedFailed) {
      throw new Error('A feed check failed');
    }
    if (once && searchFeed.error !== null) {
      throw searchFeed.error;
    }
  } finally {
    await daemon.close();
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
