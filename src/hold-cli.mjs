import { access } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { readConfig } from './config.mjs';
import { startDaemon } from './daemon-client.mjs';
import { classifyHold, HOLD_STATE } from './hold.mjs';
import { makeNotifier } from './notify.mjs';
import { loadWatchlist } from './watchlist.mjs';

const DEFAULT_POLL_MS = 2000;

// Hold one watch's page open and report when the queue admits it. The page is
// never reloaded, because a reload gives up the place in line.
export async function runHold({
  holdId,
  url,
  start,
  poll,
  stop,
  onTransition = async () => {},
  pollMs = DEFAULT_POLL_MS,
  iterations = Infinity,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  log = console.log,
}) {
  let previous = null;
  try {
    let signals = await start(holdId, url);

    for (let i = 0; i < iterations; i++) {
      const current = classifyHold(signals);
      if (previous === null || current.state !== previous.state) {
        const position = current.position === null ? '' : ` position ${current.position}`;
        log(`hold ${holdId}: ${current.state}${position} (${current.evidence})`);
        await onTransition({ previous, current, signals });
        previous = current;
      }

      if (current.state === HOLD_STATE.ADMITTED) return current;

      await sleep(pollMs);
      signals = await poll(holdId);
    }

    return previous;
  } finally {
    await stop(holdId).catch(() => {});
  }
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
  const watchId = process.argv[2];
  if (watchId === undefined) {
    throw new Error('Usage: npm run hold -- <watch id>');
  }

  const watchlist = await loadWatchlist(config.watchlistPath);
  const watch = watchlist.find((entry) => entry.id === watchId);
  if (watch === undefined) {
    throw new Error(`No watch with id ${watchId} in ${config.watchlistPath}`);
  }

  await requireFile('the Python interpreter', config.pythonPath);
  await requireFile('the daemon', config.daemonPath);

  const daemon = startDaemon({
    pythonPath: config.pythonPath,
    scriptPath: config.daemonPath,
    timeoutMs: config.daemonTimeoutSec * 1000,
    log: console.log,
  });

  const notify = makeNotifier({ macNotify: config.macNotify });

  try {
    console.log(`Holding ${watch.label} at ${watch.url}`);
    console.log('Leave this running. A waiting room must not be reloaded.');

    await runHold({
      holdId: watch.id,
      url: watch.url,
      start: (id, target) => daemon.holdStart(id, target),
      poll: (id) => daemon.holdPoll(id),
      stop: (id) => daemon.holdStop(id),
      onTransition: async ({ current }) => {
        if (current.state === HOLD_STATE.ADMITTED) {
          await notify({
            previous: null,
            next: {
              id: watch.id,
              label: watch.label,
              url: watch.url,
              availability: 'ADMITTED',
              price: null,
              evidence: current.evidence,
              checkedAt: new Date().toISOString(),
            },
            kind: 'changed',
          });
        }
      },
      log: console.log,
    });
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
