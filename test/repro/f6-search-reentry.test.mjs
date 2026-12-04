import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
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

function product(title, price, slug) {
  return { title, price, url: `https://www.costco.com/${slug}.product.100123.html` };
}

const UPC = product(
  'Pokemon TCG 30th Celebration Ultra-Premium Collection',
  179.99,
  'pokemon-tcg-30th-celebration',
);
const ETB = product(
  'Pokemon TCG 30th Celebration Elite Trainer Box',
  49.99,
  'pokemon-tcg-30th-celebration-elite-trainer-box',
);
const PUZZLE = product(
  'Pokemon TCG 30th Celebration Puzzle',
  199,
  'pokemon-tcg-30th-celebration-puzzle',
);

async function setup(t, search = SEARCH) {
  const dir = await mkdtemp(join(tmpdir(), 'poke-f6-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'products.json'), JSON.stringify([WATCH], null, 2) + '\n');
  await writeFile(join(dir, 'searches.json'), JSON.stringify([search], null, 2) + '\n');

  return {
    dir,
    env: {
      ...process.env,
      POKE_WATCHLIST_PATH: join(dir, 'products.json'),
      POKE_SEARCHES_PATH: join(dir, 'searches.json'),
      POKE_STATE_PATH: join(dir, 'state', 'products.json'),
      POKE_SEARCHES_STATE_PATH: join(dir, 'state', 'searches.json'),
      POKE_LEADS_STATE_PATH: join(dir, 'state', 'leads.json'),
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

// A real process per check, so module-level memory cannot hide a persistence bug.
function runOnce(env, products) {
  const result = spawnSync(process.execPath, ['src/poll.mjs', '--once'], {
    cwd: ROOT,
    env: { ...env, STUB_SEARCH_PRODUCTS: JSON.stringify(products) },
    encoding: 'utf8',
    timeout: 60_000,
  });

  console.log(`\n=== --once, search products: ${products.map((p) => p.url).join(', ') || '(none)'} ===`);
  console.log(`exit ${result.status}${result.signal ? ` signal ${result.signal}` : ''}`);
  console.log(`stdout:\n${result.stdout.trimEnd()}`);
  if (result.stderr.trim() !== '') console.log(`stderr:\n${result.stderr.trimEnd()}`);
  if (result.error) console.log(`spawn error: ${result.error.message}`);

  assert.equal(
    result.status,
    0,
    `--once exited ${result.status}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}\n${result.error?.message ?? ''}`,
  );
  return result;
}

// `<date>  found  <label>  <price>  <title>  <url>`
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

function urlsOf(found) {
  return found.map((entry) => entry.url);
}

function rawOf(found) {
  return found.map((entry) => entry.raw).join('\n');
}

test('a product that leaves the match list and re-enters stays silent', async (t) => {
  const { env } = await setup(t);

  const seeded = parseFound(runOnce(env, [UPC]).stdout);
  assert.deepEqual(urlsOf(seeded), [], 'the first check seeds the search without a notification');

  const dropped = parseFound(runOnce(env, [ETB]).stdout);
  assert.deepEqual(
    urlsOf(dropped),
    [ETB.url],
    'the ETB is new in this config generation, so it announces exactly once',
  );

  const reentered = parseFound(runOnce(env, [UPC, ETB]).stdout);
  assert.deepEqual(
    urlsOf(reentered),
    [],
    `UPC was in this config generation's seed, so its return must stay silent. Got:\n${rawOf(reentered)}`,
  );
});

test('a maxPrice change re-seeds silently and resets the config generation', async (t) => {
  const { dir, env } = await setup(t);

  parseFound(runOnce(env, [UPC]).stdout);
  const dropped = parseFound(runOnce(env, [ETB]).stdout);
  assert.deepEqual(urlsOf(dropped), [ETB.url], 'the ETB announces once before the config change');

  await writeFile(
    join(dir, 'searches.json'),
    JSON.stringify([{ ...SEARCH, maxPrice: 200 }], null, 2) + '\n',
  );

  const reseed = runOnce(env, [ETB]);
  assert.deepEqual(parseFound(reseed.stdout), [], 'a maxPrice change re-seeds without a notification');
  assert.match(
    reseed.stdout,
    /changed\. Re-seeding it without a notification\./,
    `the maxPrice change must be detected as a new generation:\n${reseed.stdout}`,
  );

  const after = parseFound(runOnce(env, [ETB, PUZZLE]).stdout);
  assert.deepEqual(
    urlsOf(after),
    [PUZZLE.url],
    `PUZZLE at $199 fits the new $200 ceiling and must announce exactly once, with no UPC line. Got:\n${rawOf(after)}`,
  );
  assert.equal(after[0].label, SEARCH.label);
  assert.equal(after[0].price, '$199');
  assert.equal(after[0].title, PUZZLE.title);
});

// Runs in the generation the maxPrice change above leaves behind, so PUZZLE at
// $199 is inside the ceiling and the keyword change is the only config edit.
test('a keyword change re-seeds silently and resets the config generation', async (t) => {
  const search = { ...SEARCH, maxPrice: 200 };
  const { dir, env } = await setup(t, search);

  parseFound(runOnce(env, [UPC]).stdout);
  const dropped = parseFound(runOnce(env, [ETB]).stdout);
  assert.deepEqual(urlsOf(dropped), [ETB.url], 'the ETB announces once before the config change');

  await writeFile(
    join(dir, 'searches.json'),
    JSON.stringify([{ ...search, keywords: ['30th', 'celebration'] }], null, 2) + '\n',
  );

  const reseed = parseFound(runOnce(env, [UPC, ETB]).stdout);
  assert.deepEqual(
    urlsOf(reseed),
    [],
    `a keyword change re-seeds both existing matches without a notification. Got:\n${rawOf(reseed)}`,
  );

  const after = parseFound(runOnce(env, [UPC, ETB, PUZZLE]).stdout);
  assert.deepEqual(
    urlsOf(after),
    [PUZZLE.url],
    `PUZZLE is new in the reset generation and must announce exactly once, with UPC silent. Got:\n${rawOf(after)}`,
  );
  assert.equal(after[0].price, '$199');
});
