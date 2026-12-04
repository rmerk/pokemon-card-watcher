// Repro for finding 3: a missing searches.json is reported exactly like an
// empty one ("Search feed: no entries.") and never names the path or says how
// to turn the feed on.
//
// Runs the real surface: `node src/poll.mjs --once` against the browser-free
// stub daemon, with the watch list and state files in a temp dir. No network,
// no browser, no live retailer.

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const STUB_DAEMON = join(ROOT, 'test', 'repro', 'stub-daemon.py');
const PYTHON = execFileSync('which', ['python3'], { encoding: 'utf8' }).trim();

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
  name: 'Pokemon TCG: 30th Celebration Ultra-Premium Collection',
  seller: WATCH.seller,
  maxPrice: WATCH.maxPrice,
  checkedAt: '2026-12-04T10:00:00Z',
  latencyMs: 5,
  cached: false,
};

// Inherited POKE_* and STUB_* values would leak the developer's real config
// into the child, so strip them and set only what this run needs.
function childEnv(dir, searchesPath) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('POKE_') || key.startsWith('STUB_')) delete env[key];
  }
  delete env.CLOAKBROWSER_PYTHON;
  return {
    ...env,
    POKE_WATCHLIST_PATH: join(dir, 'products.json'),
    POKE_STATE_PATH: join(dir, 'state', 'products.json'),
    POKE_SEARCHES_PATH: searchesPath,
    POKE_SEARCHES_STATE_PATH: join(dir, 'state', 'searches.json'),
    POKE_LEADS_STATE_PATH: join(dir, 'state', 'leads.json'),
    POKE_LEADS_ENABLED: '0',
    POKE_MAC_NOTIFY: '0',
    POKE_IMESSAGE_TO: '',
    POKE_TICK_MS: '500',
    POKE_SEARCHES_INTERVAL_SEC: '60',
    POKE_HEADLESS: '1',
    POKE_DAEMON_PATH: STUB_DAEMON,
    STUB_OBSERVATIONS: JSON.stringify({ [WATCH.id]: OBSERVATION }),
    CLOAKBROWSER_PYTHON: PYTHON,
  };
}

function runPollOnce(env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['src/poll.mjs', '--once'], {
      cwd: ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      output += chunk;
    });
    child.stderr.on('data', (chunk) => {
      output += chunk;
    });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`poll.mjs did not exit within 30s\n${output}`));
    }, 30_000);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, output });
    });
  });
}

async function runCase(t, prefix, searchesFile, searchesContents = null) {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'products.json'), JSON.stringify([WATCH], null, 2) + '\n');
  const searchesPath = join(dir, searchesFile);
  if (searchesContents !== null) await writeFile(searchesPath, searchesContents);
  const result = await runPollOnce(childEnv(dir, searchesPath));
  console.log(`--- child output (${prefix}) ---\n${result.output}--- end child output ---`);
  return { ...result, searchesPath };
}

test('a missing searches file is named as missing, with the path and how to enable the feed', async (t) => {
  const { code, signal, output, searchesPath } = await runCase(
    t,
    'poke-f3-absent-',
    'absent-searches.json',
  );

  assert.equal(signal, null, 'the child must exit on its own');
  assert.equal(code, 0, 'a missing optional feed must not fail the run');
  assert.match(output, /missing/i);
  assert.ok(
    output.includes(searchesPath),
    `the log must name the searches path it looked for\n${output}`,
  );
  assert.match(output, /(create|add an array|enable)/i);
});

test('an existing empty searches array logs no entries without claiming the file is missing', async (t) => {
  const { code, signal, output } = await runCase(t, 'poke-f3-empty-', 'searches.json', '[]\n');

  assert.equal(signal, null, 'the child must exit on its own');
  assert.equal(code, 0);
  assert.match(output, /no entries/i);
  assert.doesNotMatch(output, /missing/i);
});
