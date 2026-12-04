import { homedir } from 'node:os';
import { join } from 'node:path';

const DEFAULT_PYTHON = join(homedir(), '.local/share/uv/tools/cloakbrowser/bin/python');

function readString(env, name) {
  const raw = env[name];
  return raw === undefined ? '' : String(raw).trim();
}

function readInteger(env, name, fallback, min, max) {
  const raw = readString(env, name);
  if (raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer from ${min} to ${max} (got "${raw}")`);
  }
  return value;
}

function readBoolean(env, name, fallback) {
  const raw = readString(env, name).toLowerCase();
  if (raw === '') return fallback;
  if (['0', 'false', 'no', 'off'].includes(raw)) return false;
  if (['1', 'true', 'yes', 'on'].includes(raw)) return true;
  throw new Error(`${name} must be 0, 1, false, true, no, yes, off, or on (got "${raw}")`);
}

function readKeywords(env, name, fallback) {
  const raw = readString(env, name);
  const source = raw === '' ? fallback : raw;
  const keywords = source
    .split(',')
    .map((keyword) => keyword.trim().toLowerCase())
    .filter((keyword) => keyword !== '');
  if (keywords.length === 0) {
    throw new Error(`${name} must list at least one keyword`);
  }
  return keywords;
}

function readZip(env, name, fallback) {
  const raw = readString(env, name);
  const source = raw === '' ? fallback : raw;
  if (!/^\d{5}$/.test(source)) {
    throw new Error(`${name} must be a five-digit zip code (got "${source}")`);
  }
  return source;
}

export function readConfig(env = process.env) {
  return {
    watchlistPath: readString(env, 'POKE_WATCHLIST_PATH') || 'products.json',
    tickMs: readInteger(env, 'POKE_TICK_MS', 2000, 500, 60_000),
    macNotify: readBoolean(env, 'POKE_MAC_NOTIFY', process.platform === 'darwin'),
    imessageTo: readString(env, 'POKE_IMESSAGE_TO'),
    imessageLeads: readBoolean(env, 'POKE_IMESSAGE_LEADS', false),
    statePath: readString(env, 'POKE_STATE_PATH') || '.state/products.json',
    daemonPath: readString(env, 'POKE_DAEMON_PATH') || 'fetcher/daemon.py',
    pythonPath: readString(env, 'CLOAKBROWSER_PYTHON') || DEFAULT_PYTHON,
    daemonTimeoutSec: readInteger(env, 'POKE_DAEMON_TIMEOUT_SEC', 90, 10, 600),
    headless: readBoolean(env, 'POKE_HEADLESS', true),
    zipCode: readZip(env, 'POKE_ZIP_CODE', '55423'),
    blindAlertAfter: readInteger(env, 'POKE_BLIND_ALERT_AFTER', 5, 1, 1000),
    leadsUrl: readString(env, 'POKE_LEADS_URL') || 'https://nitter.tiekoetter.is/PokemonRestocks',
    leadsKeywords: readKeywords(env, 'POKE_LEADS_KEYWORDS', 'target,walmart'),
    leadsIntervalSec: readInteger(env, 'POKE_LEADS_INTERVAL_SEC', 600, 60, 3600),
    leadsEnabled: readBoolean(env, 'POKE_LEADS_ENABLED', true),
    leadsStatePath: readString(env, 'POKE_LEADS_STATE_PATH') || '.state/leads.json',
    searchesPath: readString(env, 'POKE_SEARCHES_PATH') || 'searches.json',
    searchesIntervalSec: readInteger(env, 'POKE_SEARCHES_INTERVAL_SEC', 300, 60, 3600),
    searchesEnabled: readBoolean(env, 'POKE_SEARCHES_ENABLED', true),
    searchesStatePath: readString(env, 'POKE_SEARCHES_STATE_PATH') || '.state/searches.json',
  };
}
