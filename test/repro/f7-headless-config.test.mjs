import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

// Finding 7: POKE_HEADLESS is read into config.headless but never reaches
// startDaemon, so fetcher/daemon.py never sees --headed and always launches a
// headless browser. docs/reference.md promises POKE_HEADLESS=0 opens a visible
// window, which is how an operator signs in to a retailer.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const STUB_DAEMON = join(ROOT, 'test/repro/stub-daemon.py');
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
  latencyMs: 210,
  cached: false,
};

function childEnv(dir, headless) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('POKE_') || key.startsWith('STUB_') || key === 'CLOAKBROWSER_PYTHON') {
      delete env[key];
    }
  }
  return Object.assign(env, {
    POKE_WATCHLIST_PATH: join(dir, 'products.json'),
    POKE_DAEMON_PATH: STUB_DAEMON,
    CLOAKBROWSER_PYTHON: PYTHON,
    POKE_STATE_PATH: join(dir, 'products-state.json'),
    POKE_SEARCHES_STATE_PATH: join(dir, 'searches-state.json'),
    POKE_HEADLESS: headless,
    POKE_LEADS_ENABLED: '0',
    POKE_MAC_NOTIFY: '0',
    POKE_IMESSAGE_TO: '',
    POKE_TICK_MS: '500',
    POKE_SEARCHES_ENABLED: '0',
    STUB_OBSERVATIONS: JSON.stringify({ [WATCH.id]: OBSERVATION }),
    STUB_ARGV_LOG: join(dir, 'daemon-argv.log'),
  });
}

async function runOnce(t, headless) {
  const dir = await mkdtemp(join(tmpdir(), 'poke-f7-headless-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  await writeFile(join(dir, 'products.json'), JSON.stringify([WATCH], null, 2));
  const env = childEnv(dir, headless);

  const result = await new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, ['src/poll.mjs', '--once'], {
      cwd: ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (code, signal) => resolvePromise({ code, signal, stdout, stderr }));
  });

  const argvText = await readFile(env.STUB_ARGV_LOG, 'utf8');
  const argvLines = argvText.split('\n').filter((line) => line.trim() !== '');

  console.log(`--- POKE_HEADLESS=${headless} child stdout ---\n${result.stdout}`);
  console.log(`--- POKE_HEADLESS=${headless} child stderr ---\n${result.stderr}`);
  console.log(`--- POKE_HEADLESS=${headless} daemon argv ---\n${argvLines.join('\n')}`);

  return { ...result, argvLines };
}

function assertCheckedTheWatch(run) {
  assert.match(
    run.stdout,
    /Seeding it from this check/,
    `the watch was never checked, so the run proves nothing\n${run.stderr}`,
  );
  assert.ok(run.argvLines.length > 0, 'the stub daemon never started');
}

test('POKE_HEADLESS=0 passes --headed so a visible browser opens for sign-in', async (t) => {
  const run = await runOnce(t, '0');
  assert.equal(run.code, 0, `poll.mjs exited ${run.code} (signal ${run.signal})\n${run.stderr}`);
  assertCheckedTheWatch(run);
  for (const line of run.argvLines) {
    const argv = JSON.parse(line);
    assert.ok(argv.includes('--headed'), `daemon argv ${JSON.stringify(argv)} lacks --headed`);
  }
});

test('POKE_HEADLESS=1 starts the daemon without --headed', async (t) => {
  const run = await runOnce(t, '1');
  assert.equal(run.code, 0, `poll.mjs exited ${run.code} (signal ${run.signal})\n${run.stderr}`);
  assertCheckedTheWatch(run);
  for (const line of run.argvLines) {
    const argv = JSON.parse(line);
    assert.ok(!argv.includes('--headed'), `daemon argv ${JSON.stringify(argv)} carries --headed`);
  }
});
