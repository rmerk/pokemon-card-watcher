import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

// Repro for finding 1: a present-but-corrupt search state file is reseeded and
// overwritten instead of failing loudly, so a product that appeared in the gap
// is recorded as already seen and never notified. A missing file is a first run
// and must stay a silent seed.

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const pythonPath = execFileSync('which', ['python3'], { encoding: 'utf8' }).trim();

const WATCH = {
  id: 'costco-30th-upc',
  label: '30th Celebration UPC (Costco)',
  retailer: 'costco',
  url: 'https://www.costco.com/pokemon-30th-celebration-upc.html',
  seller: 'Costco',
  maxPrice: 179.99,
};

const SEARCH = {
  label: 'Costco 30th Celebration',
  url: 'https://www.costco.com/s?keyword=pokemon+30th+celebration',
  keywords: ['30th'],
  maxPrice: 179.99,
};

const PRODUCT = {
  title: 'Pokemon TCG 30th Celebration Ultra-Premium Collection',
  price: 139.99,
  url: 'https://www.costco.com/pokemon-30th-celebration-upc.html',
};

const OBSERVATION = {
  id: WATCH.id,
  label: WATCH.label,
  retailer: WATCH.retailer,
  url: WATCH.url,
  availability: 'OUT_OF_STOCK',
  display: 'NOT_AVAILABLE',
  evidence: '_availability.state=NOT_AVAILABLE',
  price: 179.99,
  name: PRODUCT.title,
  seller: WATCH.seller,
  maxPrice: WATCH.maxPrice,
  checkedAt: '2026-12-04T10:00:00.000Z',
  latencyMs: 120,
  cached: false,
};

const PRODUCT_SEED_LINE = `No state for ${WATCH.label}. Seeding it from this check without a notification.`;

function pollEnv(dir, searchStatePath) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('POKE_')) delete env[key];
  }
  Object.assign(env, {
    CLOAKBROWSER_PYTHON: pythonPath,
    POKE_DAEMON_PATH: join(repoRoot, 'test/repro/stub-daemon.py'),
    POKE_WATCHLIST_PATH: join(dir, 'products.json'),
    POKE_SEARCHES_PATH: join(dir, 'searches.json'),
    POKE_STATE_PATH: join(dir, 'products.state.json'),
    POKE_SEARCHES_STATE_PATH: searchStatePath,
    POKE_LEADS_ENABLED: '0',
    POKE_MAC_NOTIFY: '0',
    POKE_IMESSAGE_TO: '',
    POKE_TICK_MS: '500',
    POKE_SEARCHES_INTERVAL_SEC: '60',
    POKE_HEADLESS: '1',
    STUB_OBSERVATIONS: JSON.stringify({ [WATCH.id]: OBSERVATION }),
    STUB_SEARCH_PRODUCTS: JSON.stringify([PRODUCT]),
  });
  return env;
}

async function runPoll(dir, searchStatePath) {
  await writeFile(join(dir, 'products.json'), JSON.stringify([WATCH], null, 2) + '\n');
  await writeFile(join(dir, 'searches.json'), JSON.stringify([SEARCH], null, 2) + '\n');

  const child = spawn(process.execPath, ['src/poll.mjs', '--once'], {
    cwd: repoRoot,
    env: pollEnv(dir, searchStatePath),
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

  const { code, signal } = await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (exitCode, exitSignal) => resolve({ code: exitCode, signal: exitSignal }));
  });

  console.log(`[poll stdout]\n${stdout}`);
  console.log(`[poll stderr]\n${stderr}`);

  return { code, signal, stdout, stderr, output: stdout + stderr };
}

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'poke-repro-f1-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('a corrupt search state fails loudly and is left untouched', { timeout: 30_000 }, async (t) => {
  const dir = await tempDir(t);
  const searchStatePath = join(dir, 'searches.state.json');
  const corrupt = '{';
  await writeFile(searchStatePath, corrupt);
  const before = await readFile(searchStatePath);

  const result = await runPoll(dir, searchStatePath);
  const { output } = result;

  await t.test('exits 1', () => {
    assert.equal(
      result.code,
      1,
      `expected exit code 1, got ${result.code} (signal ${result.signal})\n${output}`,
    );
  });

  await t.test('logs the path, that it is not valid JSON, and to fix or delete it', () => {
    const line = output
      .split('\n')
      .find(
        (candidate) =>
          candidate.includes(searchStatePath) &&
          /not valid json/i.test(candidate) &&
          /fix or delete/i.test(candidate),
      );
    assert.ok(
      line,
      `no log line named ${searchStatePath}, said it is not valid JSON, and said to fix or delete it\n${output}`,
    );
  });

  await t.test('leaves the corrupt file byte-identical', async () => {
    const after = await readFile(searchStatePath);
    assert.ok(
      after.equals(before),
      `the corrupt search state was overwritten; before ${JSON.stringify(corrupt)}, after ${JSON.stringify(after.toString('utf8'))}\n${output}`,
    );
  });

  await t.test('still ran the product watch first', () => {
    assert.ok(
      output.includes(PRODUCT_SEED_LINE),
      `missing the product seed line: ${PRODUCT_SEED_LINE}\n${output}`,
    );
  });
});

test('a missing search state stays a silent seed', { timeout: 30_000 }, async (t) => {
  const dir = await tempDir(t);
  const searchStatePath = join(dir, 'searches.state.json');

  const result = await runPoll(dir, searchStatePath);
  const { output } = result;

  assert.equal(
    result.code,
    0,
    `expected exit code 0, got ${result.code} (signal ${result.signal})\n${output}`,
  );
  assert.ok(
    !/not valid json/i.test(output),
    `a missing search state must not log a not-valid-JSON line\n${output}`,
  );

  const raw = await readFile(searchStatePath, 'utf8').catch(() => null);
  assert.ok(raw !== null, `the seed did not create the search state file at ${searchStatePath}\n${output}`);

  const saved = JSON.parse(raw);
  assert.equal(saved.searches[SEARCH.url].matches.length, 1, output);
  assert.equal(saved.searches[SEARCH.url].matches[0].url, PRODUCT.url, output);
});
