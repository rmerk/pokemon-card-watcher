export const RETAILERS = [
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
const KINDS = new Set(['restock', 'invite', 'drawing', 'queue']);
const MAX_TITLE_LENGTH = 300;

function nonEmptyString(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function sanitizeTitle(text) {
  const clean = String(text ?? '')
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const chars = [...clean];
  return chars.length > MAX_TITLE_LENGTH ? chars.slice(0, MAX_TITLE_LENGTH).join('').trimEnd() : clean;
}

export function parseAlert(raw) {
  if (!raw || typeof raw !== 'object') return null;

  const id = typeof raw.id === 'string' && raw.id.trim() !== '' ? raw.id : null;
  if (!id) return null;

  if (typeof raw.detectedAt !== 'string' || Number.isNaN(Date.parse(raw.detectedAt))) return null;

  const retailer = nonEmptyString(raw.retailer);

  return {
    id,
    detectedAt: raw.detectedAt,
    retailer: retailer !== null && RETAILER_SET.has(retailer) ? retailer : '',
    kind: KINDS.has(raw.kind) ? raw.kind : 'restock',
    title: sanitizeTitle(raw.title),
    productUrl: nonEmptyString(raw.productUrl),
    confidence: raw.confidence === 'high' || raw.confidence === 'low' ? raw.confidence : 'low',
    endedAt: nonEmptyString(raw.endedAt),
    price: finiteNumber(raw.price),
    msrp: finiteNumber(raw.msrp),
    markupPct: finiteNumber(raw.markupPct),
  };
}

export function matchesQuery(alert, query) {
  const needle = String(query ?? '').trim().toLowerCase();
  return needle === '' || alert.title.toLowerCase().includes(needle);
}

export function withinMarkup(alert, maxMarkupPct) {
  return alert.markupPct == null || alert.markupPct <= maxMarkupPct;
}

export function parseWaitResponse(payload) {
  const rows = Array.isArray(payload?.alerts) ? payload.alerts : [];
  const alerts = [];
  let skipped = 0;

  for (const row of rows) {
    const alert = parseAlert(row);
    if (alert) alerts.push(alert);
    else skipped++;
  }

  return {
    alerts,
    cursor: Number.isInteger(payload?.cursor) ? payload.cursor : null,
    timedOut: Boolean(payload?.timedOut),
    skipped,
  };
}

export function createSeenSet(limit = 1000) {
  const seen = new Set();
  return {
    has: (id) => seen.has(id),
    add(id) {
      if (seen.has(id)) return;
      seen.add(id);
      if (seen.size > limit) seen.delete(seen.values().next().value);
    },
  };
}

export function buildWaitArgs(config, cursor) {
  const args = {};
  if (Number.isInteger(cursor)) args.cursor = cursor;
  args.timeoutSec = config.timeoutSec;
  if (config.query.trim() !== '') args.query = config.query.trim();
  if (config.retailer) args.retailer = config.retailer;
  if (Number.isFinite(config.maxMarkupPct)) args.maxMarkupPct = config.maxMarkupPct;
  args.minConfidence = config.minConfidence;
  args.kind = config.kind;
  return args;
}
