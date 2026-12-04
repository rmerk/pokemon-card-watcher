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

function emptyWatches() {
  // A null prototype keeps an id such as "__proto__" an own entry instead of
  // setting the map's prototype and losing the observation.
  return Object.create(null);
}

function isStateFile(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  if (value.version !== STATE_VERSION) return false;
  const watches = value.watches;
  return watches !== null && typeof watches === 'object' && !Array.isArray(watches);
}

async function loadState(path, log) {
  let text;
  try {
    text = await readFile(path, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return { state: { version: STATE_VERSION, watches: emptyWatches() }, dropped: 0 };
    throw new Error(`Cannot read state file ${path}: ${err.message}`);
  }

  let value;
  try {
    value = JSON.parse(text);
  } catch (err) {
    throw new Error(`State file ${path} is not valid JSON: ${err.message}. Fix or delete it.`);
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value) || value.version !== STATE_VERSION) {
    log(`State file ${path} is from an older layout. Reseeding it.`);
    return { state: { version: STATE_VERSION, watches: emptyWatches() }, dropped: 0 };
  }
  if (!isStateFile(value)) {
    log(`State file ${path} does not hold watch state. Reseeding it.`);
    return { state: { version: STATE_VERSION, watches: emptyWatches() }, dropped: 0 };
  }

  // One bad entry must not discard every watch's state. Keep what validates,
  // name what does not, and let the caller persist the cleaned file.
  const watches = emptyWatches();
  let dropped = 0;
  for (const [id, entry] of Object.entries(value.watches)) {
    if (isObservationState(entry, id)) {
      watches[id] = entry;
    } else {
      dropped += 1;
      log(`State file ${path} dropped the entry for ${id}: it is not a valid observation.`);
    }
  }
  return { state: { ...value, watches }, dropped };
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
  const { state, dropped } = await loadState(statePath, log);
  const blindStreak = new Map();
  const blindAlerted = new Set();
  let lastSearchAt = -Infinity;
  let attempted = 0;
  let failed = 0;
  let feedFailed = false;
  let stateFailed = false;
  // A cleaned state file still needs one save even when no observation changes.
  let savePending = dropped > 0;

  for (let i = 0; i < iterations; i++) {
    const cycleStart = now();
    const isLast = i + 1 >= iterations;
    let dirty = false;
    const nextWatches = Object.assign(emptyWatches(), state.watches);
    const pending = [];
    const blindPending = [];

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
        pending.push({ watch, previous, next: observation, kind: notify });
      }

      // Blind streaks get one alert, then stay quiet until sight returns.
      if (isBlind(observation)) {
        const streak = (blindStreak.get(watch.id) ?? 0) + 1;
        blindStreak.set(watch.id, streak);
        if (streak === blindAlertAfter && !blindAlerted.has(watch.id)) {
          blindAlerted.add(watch.id);
          blindPending.push({ watch, previous, next: observation, kind: 'blind' });
        }
      } else {
        blindStreak.set(watch.id, 0);
        blindAlerted.delete(watch.id);
      }

      if (kind !== 'unchanged') {
        nextWatches[watch.id] = observation;
        dirty = true;
      }
    }

    // The persisted observation is the gate for a transition alert. Save first,
    // then deliver what the save recorded. A failed save keeps the old in-memory
    // state, suppresses this cycle's transitions, and retries next cycle, which
    // re-detects them against the still-persisted previous state.
    if (dirty || savePending) {
      try {
        await writeJsonAtomic(statePath, { ...state, watches: nextWatches });
        state.watches = nextWatches;
        savePending = false;
      } catch (err) {
        stateFailed = true;
        savePending = true;
        pending.length = 0;
        log(`state save failed: ${err?.message ?? err}`);
      }
    }

    for (const change of pending) {
      try {
        await notifier(change);
      } catch (err) {
        log(`notification failed for ${change.watch.label}: ${err?.message ?? err}`);
      }
    }

    for (const change of blindPending) {
      try {
        await notifier(change);
      } catch (err) {
        log(`blind alert failed for ${change.watch.label}: ${err?.message ?? err}`);
      }
    }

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

  return { attempted, failed, feedFailed, stateFailed };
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
    daemonArgs: config.headless ? [] : ['--headed'],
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
    if (once && summary.stateFailed) {
      throw new Error('A state save failed');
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
