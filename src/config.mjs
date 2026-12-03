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

export function readConfig(env = process.env) {
  return {
    watchlistPath: readString(env, 'POKE_WATCHLIST_PATH') || 'products.json',
    intervalSec: readInteger(env, 'POKE_INTERVAL_SEC', 300, 60, 3600),
    macNotify: readBoolean(env, 'POKE_MAC_NOTIFY', process.platform === 'darwin'),
    imessageTo: readString(env, 'POKE_IMESSAGE_TO'),
    statePath: readString(env, 'POKE_STATE_PATH') || '.state/products.json',
    fetcherPath: readString(env, 'POKE_FETCHER_PATH') || 'fetcher/fetch_product.py',
    pythonPath: readString(env, 'CLOAKBROWSER_PYTHON') || DEFAULT_PYTHON,
    fetcherTimeoutSec: readInteger(env, 'POKE_FETCH_TIMEOUT_SEC', 120, 10, 300),
    leadsUrl: readString(env, 'POKE_LEADS_URL') || 'https://nitter.tiekoetter.is/PokemonRestocks',
    leadsFetcherPath: readString(env, 'POKE_LEADS_FETCHER_PATH') || 'fetcher/fetch_leads.py',
    leadsKeywords: readKeywords(env, 'POKE_LEADS_KEYWORDS', 'target,walmart'),
    leadsIntervalSec: readInteger(env, 'POKE_LEADS_INTERVAL_SEC', 600, 60, 3600),
    leadsEnabled: readBoolean(env, 'POKE_LEADS_ENABLED', true),
    leadsStatePath: readString(env, 'POKE_LEADS_STATE_PATH') || '.state/leads.json',
  };
}
