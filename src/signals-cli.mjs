// npm run signals            check every due source, then keep going
// npm run signals:once       one pass over every due source
// npm run signals -- --status           print each source and every stopped site
// npm run signals -- --clear <site>     resume a site stopped by a block

import { pathToFileURL } from 'node:url';
import { readSignalConfig } from './signals-config.mjs';
import { sendText } from './imessage.mjs';
import { showMacNotification } from './notify.mjs';
import { loadSignals, loadSignalState, runSignalsOnce, saveSignalState } from './signals.mjs';
import { oneLine } from './text.mjs';

const TICK_MS = 60_000;

const KIND_LABELS = { lead: 'LEAD', queue: 'QUEUE', stock: 'STOCK', blocked: 'STOPPED' };

export function formatSignal(alert, at = new Date()) {
  return [
    at.toISOString(),
    KIND_LABELS[alert.kind] ?? alert.kind,
    oneLine(alert.source.label),
    oneLine(alert.title),
    oneLine(alert.detail ?? ''),
    oneLine(alert.url ?? ''),
  ].join('  ');
}

export function makeSignalNotifier({ macNotify, imessageTo, textSignals, log = console.log, send = sendText, show = showMacNotification }) {
  return function notify(alert) {
    log(formatSignal(alert));
    const head = `${KIND_LABELS[alert.kind] ?? alert.kind} ${oneLine(alert.title)}`;
    if (macNotify && process.platform === 'darwin') {
      show(`Pokemon: check by hand`, `${head} ${oneLine(alert.url ?? '')}`, log);
    }
    if (imessageTo && textSignals) {
      send({ to: imessageTo, text: `${head}  ${oneLine(alert.url ?? '')}`, log });
    }
  };
}

function printStatus(sources, state) {
  for (const source of sources) {
    const record = state.sources[source.id] ?? {};
    const stopped = state.stopped[source.site];
    const status = !source.enabled ? 'off' : stopped ? 'STOPPED' : 'on';
    console.log(
      `${status.padEnd(7)} ${source.kind.padEnd(7)} every ${String(source.minIntervalSec).padStart(5)}s  ` +
        `${source.id}  last ${record.lastCheckedAt ?? 'never'}${record.evidence ? `  ${record.evidence}` : ''}`,
    );
  }
  for (const [site, stop] of Object.entries(state.stopped)) {
    console.log(`stopped ${site} at ${stop.at} by ${stop.sourceId}: ${stop.reason}`);
  }
}

async function main(argv) {
  const config = readSignalConfig();
  const sources = await loadSignals(config.signalsPath);
  const state = await loadSignalState(config.statePath);

  if (argv.includes('--status')) {
    printStatus(sources, state);
    return 0;
  }
  const clearAt = argv.indexOf('--clear');
  if (clearAt !== -1) {
    const site = argv[clearAt + 1];
    if (!site || !state.stopped[site]) {
      console.error(`Nothing to clear. Stopped sites: ${Object.keys(state.stopped).join(', ') || 'none'}`);
      return 1;
    }
    delete state.stopped[site];
    await saveSignalState(config.statePath, state);
    console.log(`Cleared ${site}. Its sources run again at their next due time.`);
    return 0;
  }

  const notify = makeSignalNotifier(config);
  const options = {
    sources,
    state,
    notify,
    discordToken: config.discordToken,
    bestBuyKey: config.bestBuyKey,
    robots: new Map(),
  };
  const enabled = sources.filter((s) => s.enabled);
  console.log(`Signals: ${enabled.length} of ${sources.length} sources on (state ${config.statePath})`);
  printStatus(sources, state);

  const once = argv.includes('--once');
  for (;;) {
    const { failed } = await runSignalsOnce(options);
    await saveSignalState(config.statePath, state);
    if (once) return failed > 0 && failed === enabled.length ? 1 : 0;
    await new Promise((resolve) => setTimeout(resolve, TICK_MS));
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error(err?.message ?? err);
      process.exit(1);
    },
  );
}
