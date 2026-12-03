import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readConfig } from '../src/config.mjs';

test('readConfig returns the documented defaults', () => {
  assert.deepEqual(readConfig({}), {
    watchlistPath: 'products.json',
    intervalSec: 300,
    macNotify: process.platform === 'darwin',
    imessageTo: '',
    statePath: '.state/products.json',
    fetcherPath: 'fetcher/fetch_product.py',
    pythonPath: join(homedir(), '.local/share/uv/tools/cloakbrowser/bin/python'),
    fetcherTimeoutSec: 120,
    leadsUrl: 'https://nitter.tiekoetter.is/PokemonRestocks',
    leadsFetcherPath: 'fetcher/fetch_leads.py',
    leadsKeywords: ['target', 'walmart'],
    leadsIntervalSec: 600,
    leadsEnabled: true,
    leadsStatePath: '.state/leads.json',
  });
});

test('readConfig reads every setting from the environment', () => {
  const config = readConfig({
    POKE_WATCHLIST_PATH: ' /tmp/products.json ',
    POKE_INTERVAL_SEC: '60',
    POKE_MAC_NOTIFY: '0',
    POKE_IMESSAGE_TO: ' +15551234567 ',
    POKE_STATE_PATH: '/tmp/state.json',
    POKE_FETCHER_PATH: '/opt/fetch.py',
    CLOAKBROWSER_PYTHON: '/opt/python',
    POKE_FETCH_TIMEOUT_SEC: '300',
    POKE_LEADS_URL: ' https://example.com/PokemonRestocks ',
    POKE_LEADS_FETCHER_PATH: '/opt/leads.py',
    POKE_LEADS_KEYWORDS: ' Target, Walmart ',
    POKE_LEADS_INTERVAL_SEC: '120',
    POKE_LEADS_ENABLED: '0',
    POKE_LEADS_STATE_PATH: '/tmp/leads.json',
  });

  assert.equal(config.watchlistPath, '/tmp/products.json');
  assert.equal(config.intervalSec, 60);
  assert.equal(config.macNotify, false);
  assert.equal(config.imessageTo, '+15551234567');
  assert.equal(config.statePath, '/tmp/state.json');
  assert.equal(config.fetcherPath, '/opt/fetch.py');
  assert.equal(config.pythonPath, '/opt/python');
  assert.equal(config.fetcherTimeoutSec, 300);
  assert.equal(config.leadsUrl, 'https://example.com/PokemonRestocks');
  assert.equal(config.leadsFetcherPath, '/opt/leads.py');
  assert.deepEqual(config.leadsKeywords, ['target', 'walmart']);
  assert.equal(config.leadsIntervalSec, 120);
  assert.equal(config.leadsEnabled, false);
  assert.equal(config.leadsStatePath, '/tmp/leads.json');
});

test('readConfig falls back to the defaults for empty values', () => {
  const config = readConfig({ POKE_WATCHLIST_PATH: '  ', POKE_STATE_PATH: '  ' });

  assert.equal(config.watchlistPath, 'products.json');
  assert.equal(config.statePath, '.state/products.json');
});

test('readConfig rejects an interval outside 60 to 3600 seconds', () => {
  assert.throws(() => readConfig({ POKE_INTERVAL_SEC: '59' }), /POKE_INTERVAL_SEC/);
  assert.throws(() => readConfig({ POKE_INTERVAL_SEC: '3601' }), /POKE_INTERVAL_SEC/);
  assert.throws(() => readConfig({ POKE_INTERVAL_SEC: '2.5' }), /POKE_INTERVAL_SEC/);
});

test('readConfig rejects a fetch timeout outside 10 to 300 seconds', () => {
  assert.throws(() => readConfig({ POKE_FETCH_TIMEOUT_SEC: '9' }), /POKE_FETCH_TIMEOUT_SEC/);
  assert.throws(() => readConfig({ POKE_FETCH_TIMEOUT_SEC: '301' }), /POKE_FETCH_TIMEOUT_SEC/);
});

test('readConfig rejects an unknown boolean and names the variable', () => {
  assert.throws(() => readConfig({ POKE_MAC_NOTIFY: 'sometimes' }), /POKE_MAC_NOTIFY/);
});

test('readConfig rejects a lead interval outside 60 to 3600 seconds', () => {
  assert.throws(() => readConfig({ POKE_LEADS_INTERVAL_SEC: '59' }), /POKE_LEADS_INTERVAL_SEC/);
  assert.throws(() => readConfig({ POKE_LEADS_INTERVAL_SEC: '3601' }), /POKE_LEADS_INTERVAL_SEC/);
});

test('readConfig rejects a lead keyword list with no keywords', () => {
  assert.throws(() => readConfig({ POKE_LEADS_KEYWORDS: ' , , ' }), /POKE_LEADS_KEYWORDS/);
});
