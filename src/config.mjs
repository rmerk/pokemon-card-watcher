const RETAILERS = [
  'amazon',
  'bestbuy',
  'costco',
  'gamestop',
  'hottopic',
  'macys',
  'pokemoncenter',
  'samsclub',
  'target',
  'walmart',
];
const RETAILER_SET = new Set(RETAILERS);
const CONFIDENCES = new Set(['high', 'low']);
const KINDS = new Set(['restock', 'invite', 'drawing', 'queue', 'any']);

function readString(env, name) {
  const raw = env[name];
  return raw === undefined ? '' : String(raw).trim();
}

function readEnum(env, name, allowed, fallback) {
  const value = readString(env, name).toLowerCase();
  if (value === '') return fallback;
  if (!allowed.has(value)) {
    throw new Error(`${name} must be one of ${[...allowed].join(', ')} (got "${value}")`);
  }
  return value;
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

function readNumber(env, name, fallback, min, max) {
  const raw = readString(env, name);
  if (raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${name} must be a number from ${min} to ${max} (got "${raw}")`);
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

export function readConfig(env = process.env) {
  const retailerValue = readString(env, 'POKE_RETAILER').toLowerCase();
  let retailer = null;
  if (retailerValue !== '') {
    if (!RETAILER_SET.has(retailerValue)) {
      throw new Error(`POKE_RETAILER must be one of ${RETAILERS.join(', ')} (got "${retailerValue}")`);
    }
    retailer = retailerValue;
  }

  const query = readString(env, 'POKE_QUERY');
  if (query.length > 120) {
    throw new Error(`POKE_QUERY must be 120 characters or fewer (got ${query.length})`);
  }

  return {
    query,
    retailer,
    maxMarkupPct: readNumber(env, 'POKE_MAX_MARKUP_PCT', 10, 0, 1000),
    minConfidence: readEnum(env, 'POKE_MIN_CONFIDENCE', CONFIDENCES, 'high'),
    kind: readEnum(env, 'POKE_KIND', KINDS, 'restock'),
    timeoutSec: readInteger(env, 'POKE_TIMEOUT_SEC', 20, 1, 45),
    macNotify: readBoolean(env, 'POKE_MAC_NOTIFY', process.platform === 'darwin'),
    statePath: readString(env, 'POKE_STATE_PATH') || '.state/watch.json',
    sinceHours: readInteger(env, 'POKE_SINCE_HOURS', 24, 1, 2160),
    limit: readInteger(env, 'POKE_LIMIT', 25, 1, 200),
  };
}
