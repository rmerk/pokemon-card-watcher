import { randomUUID } from 'node:crypto';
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
  let text;
  try {
    text = await readFile(path, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw new Error(`Cannot read cursor file ${path}: ${err.message}. Fix or delete the file.`);
  }

  let value;
  try {
    value = JSON.parse(text);
  } catch (err) {
    throw new Error(`Cursor file ${path} is not valid JSON: ${err.message}. Fix or delete the file.`);
  }
  if (!Number.isInteger(value)) {
    throw new Error(`Cursor file ${path} does not hold an integer cursor. Fix or delete the file.`);
  }
  return value;
}

export async function saveCursor(path, cursor) {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(tmp, JSON.stringify(cursor));
  await rename(tmp, path);
}

function backoffMs(failures) {
  return Math.min(BASE_BACKOFF_MS * 2 ** (failures - 1), MAX_BACKOFF_MS);
}

function fatalError(err) {
  if (err.status === 401) {
    const detail = err.message ? `: ${err.message}` : '';
    return new Error(
      `API key rejected (HTTP 401)${detail}. Check BUJUS_API_KEY at https://bujusjujus.com/api-access.`,
    );
  }
  if (err.status === 403) {
    return new Error(
      `API refused this key (HTTP 403): ${err.message}. The key may be valid but the account may be inactive or lack access. Check your plan at https://bujusjujus.com/api-access.`,
    );
  }
  return new Error(
    `API refused the request: ${err.message}. The watcher stopped; fix the key, plan, or filter and restart.`,
  );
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
    let response;
    try {
      response = await client('wait_for_drop', buildWaitArgs(config, cursor));
    } catch (err) {
      if (err?.permanent || err?.status === 401 || err?.status === 403) throw fatalError(err);

      failures++;
      const waitMs = backoffMs(failures);
      log(`wait_for_drop failed: ${err?.message ?? err} (retrying in ${waitMs / 1000}s)`);
      await sleep(waitMs);
      continue;
    }

    failures = 0;

    const { alerts, cursor: nextCursor, skipped } = parseWaitResponse(response);
    if (skipped > 0) log(`skipped ${skipped} malformed alert(s)`);

    const batch = new Set();
    try {
      for (const alert of alerts) {
        if (seen.has(alert.id) || batch.has(alert.id)) continue;
        await notifier(alert);
        batch.add(alert.id);
        seen.add(alert.id);
      }
    } catch (err) {
      failures++;
      const waitMs = backoffMs(failures);
      log(`notification failed: ${err?.message ?? err} (retrying in ${waitMs / 1000}s)`);
      await sleep(waitMs);
      continue;
    }

    if (Number.isInteger(nextCursor)) {
      try {
        await saveCursor(statePath, nextCursor);
      } catch (err) {
        throw new Error(`Cannot save cursor to ${statePath}: ${err.message}`);
      }
      cursor = nextCursor;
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
