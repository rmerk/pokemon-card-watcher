// An order intent is the user's written authorization to spend money. It is
// deliberately awkward to write: a person has to name the watch, cap the total,
// set an expiry, and type the phrase. Nothing here is inferred from a config
// default, because a default that spends money is not a default.

export const AUTHORIZATION_PHRASE = 'I authorize this purchase';

export const MAX_QUANTITY = 5;

export class IntentError extends Error {}

function fail(message) {
  throw new IntentError(message);
}

function readBoolean(value, fallback, where) {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') fail(`${where} must be true or false`);
  return value;
}

export function parseIntent(value, { watchlist, now = new Date() } = {}) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    fail('order intent must be a JSON object');
  }

  if (value.authorization !== AUTHORIZATION_PHRASE) {
    fail(`authorization must be exactly "${AUTHORIZATION_PHRASE}"`);
  }

  const watchId = typeof value.watchId === 'string' ? value.watchId.trim() : '';
  if (watchId === '') fail('watchId must be a non-empty string');

  const watch = (watchlist ?? []).find((entry) => entry.id === watchId);
  if (watch === undefined) fail(`watchId ${watchId} is not in the watch list`);

  const quantity = value.quantity ?? 1;
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) {
    fail(`quantity must be an integer from 1 to ${MAX_QUANTITY}`);
  }

  const maxTotal = value.maxTotal;
  if (typeof maxTotal !== 'number' || !Number.isFinite(maxTotal) || maxTotal <= 0) {
    fail('maxTotal must be a positive number');
  }

  // An intent that cannot cover the ceiling times the quantity can never
  // succeed, so reject it now instead of failing at the payment page.
  if (typeof watch.maxPrice === 'number' && maxTotal < watch.maxPrice * quantity) {
    fail(
      `maxTotal ${maxTotal} cannot cover ${quantity} at the ${watch.maxPrice} ceiling ` +
        `(${watch.maxPrice * quantity})`,
    );
  }

  const armedUntilRaw = value.armedUntil;
  if (typeof armedUntilRaw !== 'string') fail('armedUntil must be an ISO 8601 timestamp');
  const armedUntil = new Date(armedUntilRaw);
  if (Number.isNaN(armedUntil.getTime())) fail('armedUntil must be an ISO 8601 timestamp');
  if (armedUntil.getTime() <= now.getTime()) {
    fail(`armedUntil ${armedUntilRaw} is in the past, so the intent is not armed`);
  }

  return {
    watchId,
    watch,
    quantity,
    maxTotal,
    armedUntil: armedUntil.toISOString(),
    completeWithoutMe: readBoolean(value.completeWithoutMe, false, 'completeWithoutMe'),
  };
}

export function describeIntent(intent) {
  const mode = intent.completeWithoutMe ? 'will place the order' : 'will stop at payment';
  return (
    `${intent.watch.label}: quantity ${intent.quantity}, total at most ` +
    `$${intent.maxTotal}, armed until ${intent.armedUntil}, ${mode}`
  );
}
