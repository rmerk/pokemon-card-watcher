import { execFile } from 'node:child_process';

function localDateTime(iso) {
  const date = new Date(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function oneLine(value) {
  return String(value)
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatPrice(value) {
  return value == null ? 'unknown' : `$${value}`;
}

function formatOfferPrice(previous, next) {
  if (next.offer === null) return 'no MSRP offer';
  if (previous.offer !== null && previous.offer.price !== next.offer.price) {
    return `${formatPrice(previous.offer.price)} -> ${formatPrice(next.offer.price)}`;
  }
  return formatPrice(next.offer.price);
}

function formatAvailability(value) {
  if (value == null) return 'unknown';
  return oneLine(value.replace(/^https?:\/\/schema\.org\//, ''));
}

function formatOfferAvailability(offer) {
  return offer === null ? 'unknown' : formatAvailability(offer.availability);
}

export function formatChange({ previous, next }) {
  return [
    localDateTime(next.checkedAt),
    oneLine(next.label),
    oneLine(next.name),
    formatOfferPrice(previous, next),
    formatOfferAvailability(next.offer),
    next.url,
  ].join('  ');
}

export function formatLead({ checkedAt, keyword, post }) {
  return [
    localDateTime(checkedAt),
    'lead',
    oneLine(keyword),
    oneLine(post.text.slice(0, 160)),
    post.url,
  ].join('  ');
}

// Text is untrusted, so it travels as argv and never touches a shell.
// The -- stops osascript from reading the text as options.
function showMacNotification(title, body, log) {
  execFile(
    'osascript',
    [
      '-e',
      'on run argv',
      '-e',
      'display notification (item 2 of argv) with title (item 1 of argv)',
      '-e',
      'end run',
      '--',
      title,
      body,
    ],
    (err) => {
      if (err) log('macOS notification failed: ' + err.message);
    },
  );
}

export function makeNotifier({ macNotify = true, log = console.log } = {}) {
  const useOsascript = macNotify && process.platform === 'darwin';

  return function notify(change) {
    const { previous, next } = change;
    log(formatChange(change));
    if (!useOsascript) return;

    const body = `${oneLine(next.label)}: ${formatOfferPrice(previous, next)} ${formatOfferAvailability(next.offer)}`;
    showMacNotification(oneLine(next.name), body, log);
  };
}

export function makeLeadNotifier({ macNotify = true, log = console.log } = {}) {
  const useOsascript = macNotify && process.platform === 'darwin';

  return function notifyLead(lead) {
    log(formatLead(lead));
    if (!useOsascript) return;

    const body = `${oneLine(lead.keyword)}: ${oneLine(lead.post.text.slice(0, 160))}`;
    showMacNotification('Pokemon drop lead', body, log);
  };
}
