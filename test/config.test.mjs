import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readConfig } from '../src/config.mjs';

const DEFAULT_PYTHON = join(homedir(), '.local/share/uv/tools/cloakbrowser/bin/python');

test('readConfig returns the documented defaults', () => {
  assert.deepEqual(readConfig({}), {
    watchlistPath: 'products.json',
    tickMs: 2000,
    macNotify: process.platform === 'darwin',
    imessageTo: '',
    imessageLeads: false,
    statePath: '.state/products.json',
    daemonPath: 'fetcher/daemon.py',
    pythonPath: DEFAULT_PYTHON,
    daemonTimeoutSec: 90,
    headless: true,
    zipCode: '55423',
    blindAlertAfter: 5,
    leadsUrl: 'https://nitter.tiekoetter.is/PokemonRestocks',
    leadsKeywords: ['target', 'walmart'],
    leadsIntervalSec: 600,
    leadsEnabled: true,
    leadsStatePath: '.state/leads.json',
    searchesPath: 'searches.json',
    searchesIntervalSec: 300,
    searchesEnabled: true,
    searchesStatePath: '.state/searches.json',
  });
});

test('readConfig reads every setting from the environment', () => {
  const config = readConfig({
    POKE_WATCHLIST_PATH: 'w.json',
    POKE_TICK_MS: '1500',
    POKE_MAC_NOTIFY: '0',
    POKE_IMESSAGE_TO: '+15551234567',
    POKE_IMESSAGE_LEADS: '1',
    POKE_STATE_PATH: 's.json',
    POKE_DAEMON_PATH: 'd.py',
    CLOAKBROWSER_PYTHON: '/usr/bin/python3',
    POKE_DAEMON_TIMEOUT_SEC: '120',
    POKE_HEADLESS: 'no',
    POKE_ZIP_CODE: '90210',
    POKE_BLIND_ALERT_AFTER: '3',
    POKE_LEADS_URL: 'https://example.com/timeline',
    POKE_LEADS_KEYWORDS: 'Target, Costco ,',
    POKE_LEADS_INTERVAL_SEC: '120',
    POKE_LEADS_ENABLED: 'off',
    POKE_LEADS_STATE_PATH: 'ls.json',
    POKE_SEARCHES_PATH: '/tmp/searches.json',
    POKE_SEARCHES_INTERVAL_SEC: '120',
    POKE_SEARCHES_ENABLED: '0',
    POKE_SEARCHES_STATE_PATH: '/tmp/searches-state.json',
  });

  assert.equal(config.watchlistPath, 'w.json');
  assert.equal(config.tickMs, 1500);
  assert.equal(config.macNotify, false);
  assert.equal(config.imessageTo, '+15551234567');
  assert.equal(config.imessageLeads, true);
  assert.equal(config.statePath, 's.json');
  assert.equal(config.daemonPath, 'd.py');
  assert.equal(config.pythonPath, '/usr/bin/python3');
  assert.equal(config.daemonTimeoutSec, 120);
  assert.equal(config.headless, false);
  assert.equal(config.zipCode, '90210');
  assert.equal(config.blindAlertAfter, 3);
  assert.equal(config.leadsUrl, 'https://example.com/timeline');
  assert.deepEqual(config.leadsKeywords, ['target', 'costco']);
  assert.equal(config.leadsIntervalSec, 120);
  assert.equal(config.leadsEnabled, false);
  assert.equal(config.leadsStatePath, 'ls.json');
  assert.equal(config.searchesPath, '/tmp/searches.json');
  assert.equal(config.searchesIntervalSec, 120);
  assert.equal(config.searchesEnabled, false);
  assert.equal(config.searchesStatePath, '/tmp/searches-state.json');
});

test('readConfig rejects a tick outside 500ms to 60s', () => {
  for (const value of ['499', '60001', '0', '-1', 'abc', '1.5']) {
    assert.throws(() => readConfig({ POKE_TICK_MS: value }), /POKE_TICK_MS/);
  }
});

test('readConfig accepts the tick bounds', () => {
  assert.equal(readConfig({ POKE_TICK_MS: '500' }).tickMs, 500);
  assert.equal(readConfig({ POKE_TICK_MS: '60000' }).tickMs, 60_000);
});

test('readConfig rejects a daemon timeout outside 10 to 600 seconds', () => {
  for (const value of ['9', '601', 'abc']) {
    assert.throws(() => readConfig({ POKE_DAEMON_TIMEOUT_SEC: value }), /POKE_DAEMON_TIMEOUT_SEC/);
  }
});

test('readConfig rejects a zip code that is not five digits', () => {
  for (const value of ['5542', '554233', 'abcde', '5542a']) {
    assert.throws(() => readConfig({ POKE_ZIP_CODE: value }), /POKE_ZIP_CODE/);
  }
});

test('readConfig rejects a blind alert threshold below one', () => {
  for (const value of ['0', '-1', 'abc']) {
    assert.throws(() => readConfig({ POKE_BLIND_ALERT_AFTER: value }), /POKE_BLIND_ALERT_AFTER/);
  }
});

test('readConfig rejects a lead interval outside 60 to 3600 seconds', () => {
  for (const value of ['59', '3601', 'abc']) {
    assert.throws(() => readConfig({ POKE_LEADS_INTERVAL_SEC: value }), /POKE_LEADS_INTERVAL_SEC/);
  }
});

test('readConfig rejects an empty keyword list', () => {
  assert.throws(() => readConfig({ POKE_LEADS_KEYWORDS: ' , , ' }), /at least one keyword/);
});

test('readConfig rejects a boolean that is not a known spelling', () => {
  assert.throws(() => readConfig({ POKE_MAC_NOTIFY: 'maybe' }), /POKE_MAC_NOTIFY/);
  assert.throws(() => readConfig({ POKE_LEADS_ENABLED: 'maybe' }), /POKE_LEADS_ENABLED/);
});

test('readConfig treats a blank value as unset', () => {
  assert.equal(readConfig({ POKE_TICK_MS: '   ' }).tickMs, 2000);
  assert.equal(readConfig({ POKE_ZIP_CODE: '  ' }).zipCode, '55423');
});

test('readConfig rejects a search interval outside 60 to 3600 seconds', () => {
  for (const value of ['59', '3601', '2.5']) {
    assert.throws(
      () => readConfig({ POKE_SEARCHES_INTERVAL_SEC: value }),
      /POKE_SEARCHES_INTERVAL_SEC/,
    );
  }
});

test('readConfig rejects an unknown search boolean and names the variable', () => {
  assert.throws(() => readConfig({ POKE_SEARCHES_ENABLED: 'sometimes' }), /POKE_SEARCHES_ENABLED/);
});
