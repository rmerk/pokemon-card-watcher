import { execFile } from 'node:child_process';
import { oneLine, preview } from './text.mjs';

const KIND_LABELS = {
  live: 'LIVE',
  gone: 'gone',
  changed: 'changed',
  blind: 'unreadable',
};

function localDateTime(iso) {
  const date = new Date(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function formatPrice(value) {
  return value == null ? 'price unknown' : `$${value}`;
}

function label(observation) {
  return observation.label ?? observation.id ?? 'watch';
}

export function formatChange({ next, kind }) {
  return [
    localDateTime(next.checkedAt),
    KIND_LABELS[kind] ?? kind,
    oneLine(label(next)),
    formatPrice(next.price),
    next.availability,
    oneLine(next.evidence ?? ''),
    oneLine(next.url ?? ''),
  ].join('  ');
}

export function formatLead({ checkedAt, keyword, post }) {
  return [
    localDateTime(checkedAt),
    'lead',
    oneLine(keyword),
    preview(post.text),
    oneLine(post.url),
  ].join('  ');
}

export function formatSearchMatch({ checkedAt, entry, product }) {
  const price = product.price == null ? 'price unknown' : `$${product.price}`;
  return [
    localDateTime(checkedAt),
    'found',
    oneLine(entry.label),
    price,
    oneLine(product.title),
    oneLine(product.url),
  ].join('  ');
}

// Text is untrusted, so it travels as argv and never touches a shell.
// The -- stops osascript from reading the text as options.
export function showMacNotification(title, body, log) {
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
    const { next, kind } = change;
    log(formatChange(change));
    if (!useOsascript) return;

    const body = `${oneLine(label(next))}: ${formatPrice(next.price)} ${next.availability}`;
    const title = kind === 'live' ? `${label(next)} is buyable` : oneLine(next.name ?? label(next));
    showMacNotification(title, body, log);
  };
}

export function makeLeadNotifier({ macNotify = true, log = console.log } = {}) {
  const useOsascript = macNotify && process.platform === 'darwin';

  return function notifyLead(lead) {
    log(formatLead(lead));
    if (!useOsascript) return;

    const body = `${oneLine(lead.keyword)}: ${preview(lead.post.text)}`;
    showMacNotification('Pokemon drop lead', body, log);
  };
}

export function makeSearchNotifier({ macNotify = true, log = console.log } = {}) {
  const useOsascript = macNotify && process.platform === 'darwin';

  return function notifySearch({ checkedAt, entry, product }) {
    log(formatSearchMatch({ checkedAt, entry, product }));
    if (!useOsascript) return;

    const body = `${oneLine(entry.label)}: ${formatPrice(product.price)} ${oneLine(product.title)}`;
    showMacNotification('Pokemon product found', body, log);
  };
}
