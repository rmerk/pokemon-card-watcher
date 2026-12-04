// A hold keeps one page open and reports what it shows. A waiting room must
// never reload, so the daemon opens the page once and every poll reads the
// live DOM instead of navigating.

export const HOLD_STATE = Object.freeze({
  QUEUED: 'QUEUED',
  ADMITTED: 'ADMITTED',
  CHALLENGE: 'CHALLENGE',
  UNAVAILABLE: 'UNAVAILABLE',
  UNKNOWN: 'UNKNOWN',
});

const QUEUE_MARKERS = [
  'you are in line',
  "you're in line",
  'you are now in line',
  'waiting room',
  'in the queue',
  'queue position',
  'your place in line',
  'estimated wait',
  'holding your spot',
  'please wait',
  'queue-it',
];

const BUY_BOX_MARKERS = [
  'add to cart',
  'sold out',
  'in store only',
  'in-store only',
  'check stores',
  'coming soon',
  'out of stock',
  'add to bag',
  'pre-order',
  'preorder',
];

const UNAVAILABLE_MARKERS = [
  'page not found',
  'no longer available',
  'product is unavailable',
  'this product is not available',
];

function haystack(signals) {
  const text = typeof signals.text === 'string' ? signals.text : '';
  const buttons = Array.isArray(signals.buttons) ? signals.buttons : [];
  return `${text}\n${buttons.join('\n')}`.toLowerCase();
}

function findMarker(hay, markers) {
  for (const marker of markers) {
    if (hay.includes(marker)) return marker;
  }
  return null;
}

export function queuePosition(signals) {
  const text = typeof signals.text === 'string' ? signals.text : '';
  const match =
    /position\s*#?\s*([\d,]+)/i.exec(text) ??
    /#\s*([\d,]+)\s*in\s*line/i.exec(text) ??
    /([\d,]+)\s*(?:people|persons|customers)\s*ahead/i.exec(text);
  if (match === null) return null;
  const value = Number(match[1].replace(/,/g, ''));
  return Number.isFinite(value) ? value : null;
}

// Order matters. A challenge hides everything, a queue is not the product
// page, and a buy box means the queue is behind us whatever the stock says.
export function classifyHold(signals) {
  if (signals === null || typeof signals !== 'object') {
    return { state: HOLD_STATE.UNKNOWN, evidence: 'no signals' };
  }

  const textLength = typeof signals.textLength === 'number' ? signals.textLength : 0;
  if (signals.hasCaptcha === true) {
    return { state: HOLD_STATE.CHALLENGE, evidence: 'captcha iframe' };
  }
  if (textLength > 0 && textLength < 40) {
    return { state: HOLD_STATE.CHALLENGE, evidence: `stub page (${textLength} chars)` };
  }

  const hay = haystack(signals);

  const queue = findMarker(hay, QUEUE_MARKERS);
  if (queue !== null) {
    const position = queuePosition(signals);
    return {
      state: HOLD_STATE.QUEUED,
      evidence: queue,
      position,
    };
  }

  const buyBox = findMarker(hay, BUY_BOX_MARKERS);
  if (buyBox !== null) {
    return { state: HOLD_STATE.ADMITTED, evidence: buyBox, position: null };
  }

  const gone = findMarker(hay, UNAVAILABLE_MARKERS);
  if (gone !== null) {
    return { state: HOLD_STATE.UNAVAILABLE, evidence: gone, position: null };
  }

  return { state: HOLD_STATE.UNKNOWN, evidence: `no marker in ${textLength} chars` };
}
