import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';

const execFileAsync = promisify(execFile);

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const POLLER = join(ROOT, 'src', 'poll.mjs');
const STUB_DAEMON = join(ROOT, 'test', 'repro', 'stub-daemon.py');
// The watcher targets macOS; the system interpreter runs the stub without a venv.
const PYTHON = '/usr/bin/python3';

const WATCH = {
  id: 'pc-upc-day',
  label: '30th UPC Day (Pokemon Center)',
  retailer: 'pokemoncenter',
  url: 'https://www.pokemoncenter.com/product/10-10448-121',
  seller: 'Pokemon Center',
  maxPrice: 179.99,
};

function observation(overrides = {}) {
  return {
    id: WATCH.id,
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
    checkedAt: '2026-12-04T10:00:00Z',
    latencyMs: 210,
    cached: false,
    ...overrides,
  };
}

// The notifier prints "<datetime>  LIVE  <label> ..." even with macOS
// notifications and iMessage off, so a LIVE line is an operator-visible alert.
// Split on the formatter's two-space field separator.
function liveAlerts(stdout) {
  return stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.split(/\s{2,}/)[1] === 'LIVE');
}

async function runOnce(env) {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [POLLER, '--once'], {
      cwd: ROOT,
      env,
      timeout: 30_000,
      maxBuffer: 5 * 1024 * 1024,
    });
    return { code: 0, stdout, stderr };
  } catch (err) {
    return { code: err.code, stdout: err.stdout ?? '', stderr: err.stderr ?? '' };
  }
}

test('a failed state save must not deliver the same alert twice', async (t) => {
  const tmpDir = await mkdtemp(join(tmpdir(), 'poke-f4-'));
  const stateDir = join(tmpDir, 'state');
  const statePath = join(stateDir, 'products.json');
  const watchlistPath = join(tmpDir, 'products.json');
  const searchesPath = join(tmpDir, 'searches.json');
  const searchesStatePath = join(stateDir, 'searches.json');
  const leadsStatePath = join(tmpDir, 'leads.json');

  await mkdir(stateDir);
  await writeFile(watchlistPath, JSON.stringify([WATCH], null, 2) + '\n');
  await writeFile(searchesPath, '[]\n');
  await writeFile(
    statePath,
    JSON.stringify({ version: 2, watches: { [WATCH.id]: observation() } }, null, 2) + '\n',
  );
  const seededState = await readFile(statePath);

  t.after(async () => {
    await chmod(stateDir, 0o700).catch(() => {});
    await rm(tmpDir, { recursive: true, force: true });
  });

  const env = {
    ...process.env,
    POKE_MAC_NOTIFY: '0',
    POKE_IMESSAGE_TO: '',
    POKE_LEADS_ENABLED: '0',
    POKE_TICK_MS: '500',
    POKE_HEADLESS: '1',
    POKE_ZIP_CODE: '55423',
    POKE_STATE_PATH: statePath,
    POKE_SEARCHES_STATE_PATH: searchesStatePath,
    POKE_WATCHLIST_PATH: watchlistPath,
    POKE_SEARCHES_PATH: searchesPath,
    POKE_SEARCHES_ENABLED: '0',
    POKE_LEADS_STATE_PATH: leadsStatePath,
    POKE_DAEMON_PATH: STUB_DAEMON,
    CLOAKBROWSER_PYTHON: PYTHON,
    STUB_OBSERVATIONS: JSON.stringify({
      [WATCH.id]: observation({
        availability: 'IN_STOCK',
        display: 'AVAILABLE',
        evidence: 'state=AVAILABLE',
        price: 179.99,
      }),
    }),
  };
  delete env.NODE_TEST_CONTEXT;

  // Run 1: the state directory is read-only, so writeJsonAtomic throws after
  // the notifier has already printed the LIVE line.
  await chmod(stateDir, 0o500);
  let run1;
  try {
    run1 = await runOnce(env);
  } finally {
    await chmod(stateDir, 0o700);
  }

  const stateAfterRun1 = await readFile(statePath);

  // Run 2: the save succeeds, so the poller must not alert a second time.
  const run2 = await runOnce(env);

  console.log(`--- run 1 stdout (state dir 0500) ---\n${run1.stdout}`);
  console.log(`--- run 1 stderr ---\n${run1.stderr}`);
  console.log(`--- run 2 stdout (state dir 0700) ---\n${run2.stdout}`);
  console.log(`--- run 2 stderr ---\n${run2.stderr}`);

  const run1Live = liveAlerts(run1.stdout);
  const run2Live = liveAlerts(run2.stdout);
  const totalLive = run1Live.length + run2Live.length;
  const run1Log = `${run1.stdout}\n${run1.stderr}`;

  console.log(`run 1: exit ${run1.code}, LIVE lines ${run1Live.length}`);
  console.log(`run 2: exit ${run2.code}, LIVE lines ${run2Live.length}`);
  console.log(`total LIVE lines across both runs: ${totalLive}`);

  const failures = [];
  const check = (ok, message) => {
    if (!ok) failures.push(message);
  };
  check(run1.code === 1, `run 1 exit code: expected 1, got ${run1.code}`);
  check(/save failed/i.test(run1Log), 'run 1 log: expected a /save failed/i line, got none');
  check(run1Live.length === 0, `run 1 LIVE lines: expected 0, got ${run1Live.length}`);
  check(
    Buffer.compare(stateAfterRun1, seededState) === 0,
    'run 1 state file: expected it to stay byte-identical, got a different file',
  );
  check(run2.code === 0, `run 2 exit code: expected 0, got ${run2.code}`);
  check(run2Live.length === 1, `run 2 LIVE lines: expected 1, got ${run2Live.length}`);
  check(totalLive === 1, `total LIVE lines across both runs: expected 1, got ${totalLive}`);

  assert.deepEqual(failures, [], failures.join('\n'));
});
