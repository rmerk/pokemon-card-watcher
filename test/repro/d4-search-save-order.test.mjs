// D4 repro: a failed search-state save must not deliver a `found` alert that a
// later process delivers again. Two processes are required because the old
// in-process memory hid the cross-process duplicate.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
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
  evidence: '_availability.state=NOT_AVAILABLE',
  price: 179.99,
  name: 'Pokemon TCG: 30th Celebration Ultra-Premium Collection',
  seller: WATCH.seller,
  maxPrice: WATCH.maxPrice,
  checkedAt: '2026-12-04T10:00:00Z',
  latencyMs: 210,
  cached: false,
};

const SEARCH = {
  label: 'Costco 30th Celebration',
  url: 'https://www.costco.com/s?keyword=pokemon+30th+celebration',
  keywords: ['30th'],
  maxPrice: 179.99,
};

const UPC = {
  title: 'Pokemon TCG 30th Celebration Ultra-Premium Collection',
  price: 179.99,
  url: 'https://www.costco.com/pokemon-tcg-30th-celebration.product.100123.html',
};
const ETB = {
  title: 'Pokemon TCG 30th Celebration Elite Trainer Box',
  price: 49.99,
  url: 'https://www.costco.com/pokemon-tcg-30th-celebration-elite-trainer-box.product.100456.html',
};

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'poke-d4-'));
  const stateDir = join(dir, 'state');
  t.after(async () => {
    await chmod(stateDir, 0o700).catch(() => {});
    await rm(dir, { recursive: true, force: true });
  });
  await writeFile(join(dir, 'products.json'), JSON.stringify([WATCH], null, 2) + '\n');
  await writeFile(join(dir, 'searches.json'), JSON.stringify([SEARCH], null, 2) + '\n');

  return {
    stateDir,
    statePath: join(stateDir, 'searches.json'),
    env: {
      ...process.env,
      POKE_WATCHLIST_PATH: join(dir, 'products.json'),
      POKE_SEARCHES_PATH: join(dir, 'searches.json'),
      POKE_STATE_PATH: join(stateDir, 'products.json'),
      POKE_SEARCHES_STATE_PATH: join(stateDir, 'searches.json'),
      POKE_LEADS_STATE_PATH: join(stateDir, 'leads.json'),
      POKE_DAEMON_PATH: STUB_DAEMON,
      CLOAKBROWSER_PYTHON: PYTHON,
      POKE_LEADS_ENABLED: '0',
      POKE_MAC_NOTIFY: '0',
      POKE_IMESSAGE_TO: '',
      POKE_IMESSAGE_LEADS: '0',
      POKE_TICK_MS: '500',
      POKE_SEARCHES_INTERVAL_SEC: '60',
      POKE_SEARCHES_ENABLED: '1',
      POKE_HEADLESS: '1',
      POKE_ZIP_CODE: '55423',
      STUB_OBSERVATIONS: JSON.stringify({ [WATCH.id]: OBSERVATION }),
    },
  };
}

function runOnce(env, products, expectedStatus) {
  const result = spawnSync(process.execPath, ['src/poll.mjs', '--once'], {
    cwd: ROOT,
    env: { ...env, STUB_SEARCH_PRODUCTS: JSON.stringify(products) },
    encoding: 'utf8',
    timeout: 60_000,
  });

  console.log(`\n=== --once, products: ${products.map((p) => p.url).join(', ') || '(none)'} ===`);
  console.log(`exit ${result.status}${result.signal ? ` signal ${result.signal}` : ''}`);
  console.log(`stdout:\n${result.stdout.trimEnd()}`);
  if (result.stderr.trim() !== '') console.log(`stderr:\n${result.stderr.trimEnd()}`);
  if (result.error) console.log(`spawn error: ${result.error.message}`);

  assert.equal(
    result.status,
    expectedStatus,
    `--once exited ${result.status}, expected ${expectedStatus}\n` +
      `stdout:\n${result.stdout}\nstderr:\n${result.stderr}\n${result.error?.message ?? ''}`,
  );
  return result;
}

function parseFound(stdout) {
  return stdout
    .split('\n')
    .filter((line) => line.includes('  found  '))
    .map((line) => {
      const [date, format, label, price, title, url] = line.split(/\s{2,}/);
      assert.equal(format, 'found', `unexpected notifier line: ${line}`);
      return { raw: line, date, format, label, price, title, url };
    });
}

test('a failed search-state save does not duplicate the found text across processes', async (t) => {
  const { stateDir, statePath, env } = await setup(t);

  const seeded = parseFound(runOnce(env, [UPC], 0).stdout);
  assert.deepEqual(seeded, [], 'the first check seeds the search without a notification');

  await chmod(stateDir, 0o500);
  const failed = runOnce(env, [UPC, ETB], 1);
  await chmod(stateDir, 0o700);
  const retried = runOnce(env, [UPC, ETB], 0);

  const failedFound = parseFound(failed.stdout);
  const retriedFound = parseFound(retried.stdout);
  assert.deepEqual(
    failedFound.map((entry) => entry.url),
    [],
    'a failed save must not deliver the found text',
  );
  assert.deepEqual(
    retriedFound.map((entry) => entry.url),
    [ETB.url],
    'the retry delivers the found text once',
  );
  assert.equal(failedFound.length + retriedFound.length, 1);

  const saved = JSON.parse(await readFile(statePath, 'utf8'));
  assert.deepEqual(saved.searches[SEARCH.url].seen, [UPC.url, ETB.url]);
});
