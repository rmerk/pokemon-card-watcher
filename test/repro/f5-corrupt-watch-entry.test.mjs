// Repro for finding 5: one corrupt watch entry fails isStateFile and wipes
// every watch's state, so the good watches reseed and can re-notify.
//
// Runs the real surface: `node src/poll.mjs --once` with the browser-free stub
// daemon. The stub returns exactly the observation already stored for the good
// watch, so the intended run sees no change. Only the corrupt "bad" entry makes
// the difference.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PYTHON = execFileSync('which', ['python3'], { encoding: 'utf8' }).trim();
const CHECKED_AT = '2026-12-04T10:00:00.000Z';

const WATCH = {
  id: 'good',
  label: 'Good Watch (Pokemon Center)',
  retailer: 'pokemoncenter',
  url: 'https://www.pokemoncenter.com/product/10-10448-121',
  seller: 'Pokémon Center',
  maxPrice: 179.99,
};

// Valid under parseObservation and identical to what the stub returns, so the
// good watch has no transition once its entry is read back from the state file.
const GOOD_OBSERVATION = {
  id: 'good',
  label: WATCH.label,
  retailer: WATCH.retailer,
  url: WATCH.url,
  availability: 'OUT_OF_STOCK',
  display: 'NOT_AVAILABLE',
  evidence: '_availability.state=NOT_AVAILABLE',
  price: 179.99,
  name: 'Pokemon TCG: 30th Celebration Ultra-Premium Collection',
  seller: WATCH.seller,
  maxPrice: WATCH.maxPrice,
  checkedAt: CHECKED_AT,
  latencyMs: 210,
  cached: false,
};

const BAD_ENTRY = { id: 'bad', availability: 'NOPE' };

async function makeWorkspace(t, stateValue, { compactState = false } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'poke-f5-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const paths = {
    dir,
    watchlistPath: join(dir, 'products.json'),
    statePath: join(dir, 'products-state.json'),
    searchesStatePath: join(dir, 'searches-state.json'),
    leadsStatePath: join(dir, 'leads-state.json'),
  };
  await writeFile(paths.watchlistPath, JSON.stringify([WATCH], null, 2) + '\n');
  paths.stateText = compactState
    ? JSON.stringify(stateValue)
    : JSON.stringify(stateValue, null, 2) + '\n';
  await writeFile(paths.statePath, paths.stateText);
  return paths;
}

function childEnv(paths) {
  return {
    ...process.env,
    POKE_DAEMON_PATH: 'test/repro/stub-daemon.py',
    CLOAKBROWSER_PYTHON: PYTHON,
    POKE_WATCHLIST_PATH: paths.watchlistPath,
    POKE_STATE_PATH: paths.statePath,
    POKE_SEARCHES_STATE_PATH: paths.searchesStatePath,
    POKE_LEADS_STATE_PATH: paths.leadsStatePath,
    POKE_LEADS_ENABLED: '0',
    POKE_MAC_NOTIFY: '0',
    POKE_IMESSAGE_TO: '',
    POKE_TICK_MS: '500',
    POKE_SEARCHES_ENABLED: '0',
    POKE_HEADLESS: '1',
    STUB_OBSERVATIONS: JSON.stringify({ good: GOOD_OBSERVATION }),
  };
}

function runPollOnce(paths) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, ['src/poll.mjs', '--once'], {
      cwd: ROOT,
      env: childEnv(paths),
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`poll --once did not exit within 60s\nstdout:\n${stdout}\nstderr:\n${stderr}`));
    }, 60_000);

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolvePromise({ code, signal, stdout, stderr });
    });
  });
}

function describeRun(result) {
  return `exit ${result.code}${result.signal ? ` signal ${result.signal}` : ''}\n` +
    `--- stdout ---\n${result.stdout}--- stderr ---\n${result.stderr}`;
}

test('one corrupt watch entry does not wipe the good watch state', async (t) => {
  const paths = await makeWorkspace(t, {
    version: 2,
    watches: { good: GOOD_OBSERVATION, bad: BAD_ENTRY },
  });

  const result = await runPollOnce(paths);
  console.log(describeRun(result));

  assert.equal(result.code, 0, `poll --once failed\n${describeRun(result)}`);

  const output = `${result.stdout}\n${result.stderr}`;
  assert.ok(
    !output.includes(`No state for ${WATCH.label}`),
    `the good watch was reseeded, so its saved state was wiped by the bad entry\n` +
      describeRun(result),
  );

  assert.ok(
    output
      .split('\n')
      .some((line) => line.includes('bad') && /drop/i.test(line)),
    `no log line named the bad entry and said it was dropped\n${describeRun(result)}`,
  );

  const saved = JSON.parse(await readFile(paths.statePath, 'utf8'));
  assert.equal(saved.version, 2);
  assert.equal(
    saved.watches.good?.checkedAt,
    CHECKED_AT,
    `the good entry lost its checkedAt\n${JSON.stringify(saved, null, 2)}`,
  );
  assert.equal(
    'bad' in saved.watches,
    false,
    `the bad entry survived in the saved state\n${JSON.stringify(saved, null, 2)}`,
  );
});

test('a state file with only valid entries is left untouched', async (t) => {
  const paths = await makeWorkspace(
    t,
    { version: 2, watches: { good: GOOD_OBSERVATION } },
    { compactState: true },
  );

  const result = await runPollOnce(paths);
  console.log(describeRun(result));

  assert.equal(result.code, 0, `poll --once failed\n${describeRun(result)}`);

  const output = `${result.stdout}\n${result.stderr}`;
  assert.ok(
    !/drop/i.test(output),
    `an all-valid state file produced a drop log\n${describeRun(result)}`,
  );

  const after = await readFile(paths.statePath, 'utf8');
  assert.equal(
    after,
    paths.stateText,
    `the state file was rewritten even though nothing changed\n${describeRun(result)}`,
  );
});
