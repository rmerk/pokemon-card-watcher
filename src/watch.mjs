import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildWaitArgs, createSeenSet, parseWaitResponse } from './alerts.mjs';
import { readConfig } from './config.mjs';
import { makeClient } from './mcp.mjs';
import { makeNotifier } from './notify.mjs';

const BASE_BACKOFF_MS = 5000;
const MAX_BACKOFF_MS = 60_000;

export async function loadCursor(path) {
  try {
    const value = JSON.parse(await readFile(path, 'utf8'));
    return Number.isInteger(value) ? value : null;
  } catch {
    return null;
  }
}

export async function saveCursor(path, cursor) {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  await writeFile(tmp, JSON.stringify(cursor));
  await rename(tmp, path);
}

export async function runWatcher({
  client,
  notifier,
  statePath,
  config,
  iterations = Infinity,
  log = console.log,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  let cursor = await loadCursor(statePath);
  const seen = createSeenSet();
  let failures = 0;

  for (let i = 0; i < iterations; i++) {
    try {
      const response = await client('wait_for_drop', buildWaitArgs(config, cursor));
      failures = 0;

      const { alerts, cursor: nextCursor } = parseWaitResponse(response);
      if (Number.isInteger(nextCursor)) {
        await saveCursor(statePath, nextCursor);
        cursor = nextCursor;
      }

      for (const alert of alerts) {
        if (seen.has(alert.id)) continue;
        seen.add(alert.id);
        notifier(alert);
      }
    } catch (err) {
      if (err?.status === 401 || err?.status === 403) {
        const detail = err.message ? `: ${err.message}` : '';
        throw new Error(
          `API key rejected (HTTP ${err.status})${detail}. Check BUJUS_API_KEY at https://bujusjujus.com/api-access.`,
        );
      }

      failures++;
      const waitMs = Math.min(BASE_BACKOFF_MS * 2 ** (failures - 1), MAX_BACKOFF_MS);
      log(`wait_for_drop failed: ${err?.message ?? err} (retrying in ${waitMs / 1000}s)`);
      await sleep(waitMs);
    }
  }
}

async function main() {
  const config = readConfig();
  const client = makeClient();
  const notifier = makeNotifier({ macNotify: config.macNotify });

  const filters = [
    `query=${config.query ? `"${config.query}"` : 'any'}`,
    `retailer=${config.retailer ?? 'any'}`,
    `kind=${config.kind}`,
    `minConfidence=${config.minConfidence}`,
    `maxMarkupPct=${config.maxMarkupPct}`,
  ].join(' ');
  console.log(`Watching drops: ${filters} (state ${config.statePath})`);

  process.on('SIGINT', () => process.exit(0));
  await runWatcher({ client, notifier, statePath: config.statePath, config });
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
