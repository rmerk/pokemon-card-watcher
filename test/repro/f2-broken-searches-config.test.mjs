// Finding 2: a broken optional searches.json must not take down the product
// watches. The process should log an actionable error that names the file,
// keep polling products, and let --once report the broken feed with exit 1.
//
// This test drives the real entrypoint (src/poll.mjs --once) against the
// browser-free stub daemon, so it exercises startup, the product poll, the
// search feed, and the exit path exactly as the operator runs them.

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const REPRO_DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(REPRO_DIR, '..', '..');
const POLL = join(ROOT, 'src', 'poll.mjs');
const STUB_DAEMON = join(REPRO_DIR, 'stub-daemon.py');

const WATCH = {
  id: 'pc-upc-day',
  label: '30th UPC Day (Pokemon Center)',
  retailer: 'pokemoncenter',
  url: 'https://www.pokemoncenter.com/product/10-10448-121',
  seller: 'Pokémon Center',
  maxPrice: 179.99,
};

const OBSERVATION = {
  id: WATCH.id,
  label: WATCH.label,
  retailer: WATCH.retailer,
  url: WATCH.url,
  availability: 'OUT_OF_STOCK',
  display: 'NOT_AVAILABLE',
  evidence: 'stub observation',
  price: 179.99,
  name: 'Pokemon TCG 30th Celebration Ultra-Premium Collection',
  seller: WATCH.seller,
  maxPrice: WATCH.maxPrice,
  checkedAt: '2026-12-04T10:00:00Z',
  latencyMs: 10,
  cached: false,
};

const SEARCH_ENTRY = {
  label: 'Costco 30th Celebration',
  url: 'https://www.costco.com/s?keyword=pokemon+30th+celebration',
  keywords: ['30th'],
  maxPrice: 179.99,
};

const VALID_SEARCHES = JSON.stringify([SEARCH_ENTRY], null, 2);

const SEARCH_PRODUCT = {
  title: 'Pokemon TCG 30th Celebration ETB',
  price: 49.99,
  url: 'https://example.com/30th-etb',
};

function pythonPath() {
  return execFileSync('which', ['python3'], { encoding: 'utf8' }).trim();
}

async function runPoll(t, { searchesJson, searchProducts = [] }) {
  const dir = await mkdtemp(join(tmpdir(), 'poke-f2-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const productsPath = join(dir, 'products.json');
  const searchesPath = join(dir, 'searches.json');
  const statePath = join(dir, 'products-state.json');
  const searchesStatePath = join(dir, 'searches-state.json');

  await writeFile(productsPath, JSON.stringify([WATCH], null, 2));
  await writeFile(searchesPath, searchesJson);

  const child = spawn(process.execPath, [POLL, '--once'], {
    cwd: ROOT,
    env: {
      ...process.env,
      CLOAKBROWSER_PYTHON: pythonPath(),
      POKE_WATCHLIST_PATH: productsPath,
      POKE_SEARCHES_PATH: searchesPath,
      POKE_STATE_PATH: statePath,
      POKE_SEARCHES_STATE_PATH: searchesStatePath,
      POKE_DAEMON_PATH: STUB_DAEMON,
      STUB_OBSERVATIONS: JSON.stringify({ [WATCH.id]: OBSERVATION }),
      STUB_SEARCH_PRODUCTS: JSON.stringify(searchProducts),
      POKE_LEADS_ENABLED: '0',
      POKE_MAC_NOTIFY: '0',
      POKE_IMESSAGE_TO: '',
      POKE_TICK_MS: '500',
      POKE_SEARCHES_ENABLED: '1',
      POKE_SEARCHES_INTERVAL_SEC: '60',
      POKE_HEADLESS: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });

  const code = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`poll.mjs did not exit within 30s\n${stdout}\n${stderr}`));
    }, 30_000);
    child.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.once('close', (exitCode) => {
      clearTimeout(timer);
      resolve(exitCode);
    });
  });

  const output = `${stdout}${stderr}`;
  console.log(`poll.mjs --once exit ${code}`);
  console.log(`--- child stdout ---\n${stdout.trimEnd()}`);
  console.log(`--- child stderr ---\n${stderr.trimEnd()}`);

  return { code, stdout, stderr, output, searchesPath };
}

function assertBrokenFeedKeepsProductsRunning(result) {
  const evidence = `\n--- child output ---\n${result.output}`;

  // --once still has to report the broken feed.
  assert.equal(result.code, 1, `--once should exit 1 for a broken feed${evidence}`);

  // The product watch must run regardless of the optional search config.
  assert.match(result.output, /Watching 1 entries/, `the product watches did not start${evidence}`);
  assert.ok(
    result.output.includes(`No state for ${WATCH.label}. Seeding`),
    `the product watch did not run a check${evidence}`,
  );

  // The error must name the searches file and say the feed is broken, not just
  // dump a raw parse error.
  const feedLines = result.output
    .split('\n')
    .filter((line) => line.includes(result.searchesPath));
  assert.ok(feedLines.length > 0, `no log line names ${result.searchesPath}${evidence}`);
  assert.ok(
    feedLines.some((line) => /(broken|invalid|fix)/i.test(line)),
    `the searches error is not actionable${evidence}`,
  );
}

test('invalid JSON in searches.json keeps the product watches running and --once reports it', async (t) => {
  const result = await runPoll(t, { searchesJson: '{' });
  assertBrokenFeedKeepsProductsRunning(result);
});

test('shape-invalid searches.json keeps the product watches running and --once reports it', async (t) => {
  const result = await runPoll(t, { searchesJson: JSON.stringify([{ label: '' }]) });
  assertBrokenFeedKeepsProductsRunning(result);
});

test('a valid searches.json still runs the search feed and exits 0', async (t) => {
  const result = await runPoll(t, {
    searchesJson: VALID_SEARCHES,
    searchProducts: [SEARCH_PRODUCT],
  });
  const evidence = `\n--- child output ---\n${result.output}`;

  assert.equal(result.code, 0, `a valid search feed must not fail --once${evidence}`);
  assert.match(result.output, /Watching 1 entries/, `the product watches did not start${evidence}`);
  assert.ok(
    result.output.includes(`No state for ${WATCH.label}. Seeding`),
    `the product watch did not run a check${evidence}`,
  );
  assert.match(result.output, /Search feed: 1 entries/, `the search feed did not start${evidence}`);
  assert.ok(
    result.output.includes(`No search state for ${SEARCH_ENTRY.label}. Seeding`),
    `the search feed did not run a check${evidence}`,
  );
});
