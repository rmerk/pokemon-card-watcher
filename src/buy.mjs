import { access, readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { readConfig } from './config.mjs';
import { startDaemon } from './daemon-client.mjs';
import { describeIntent, parseIntent } from './intent.mjs';
import { loadWatchlist } from './watchlist.mjs';

async function requireFile(label, path) {
  try {
    await access(path);
  } catch {
    throw new Error(`Cannot find ${label} at ${path}`);
  }
}

async function readJson(path, what) {
  let text;
  try {
    text = await readFile(path, 'utf8');
  } catch (err) {
    throw new Error(`Cannot read the ${what} at ${path}: ${err.message}`);
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`The ${what} at ${path} is not valid JSON: ${err.message}`);
  }
}

export async function main() {
  const config = readConfig();
  const intentPath = process.argv[2];
  if (intentPath === undefined) {
    throw new Error('Usage: npm run buy -- <intent file>');
  }

  const watchlist = await loadWatchlist(config.watchlistPath);
  const intent = parseIntent(await readJson(intentPath, 'order intent'), { watchlist });

  await requireFile('the Python interpreter', config.pythonPath);
  await requireFile('the daemon', config.daemonPath);

  console.log('Armed order');
  console.log(`  ${describeIntent(intent)}`);

  const daemon = startDaemon({
    pythonPath: config.pythonPath,
    scriptPath: config.daemonPath,
    timeoutMs: config.daemonTimeoutSec * 1000,
    log: console.log,
  });

  try {
    const result = await daemon.checkout(intent, {
      ...intent.watch,
      zipCode: intent.watch.zipCode ?? config.zipCode,
    });

    console.log(`\nResult: ${result.status}`);
    if (result.total !== undefined && result.total !== null) {
      console.log(`  total ${result.total}`);
    }
    for (const step of result.steps ?? []) {
      console.log(`  ${step.step}: ${step.detail}`);
      if (step.screenshot) console.log(`    ${step.screenshot}`);
    }

    if (result.status !== 'COMPLETED') {
      process.exitCode = 2;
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
