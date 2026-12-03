import { execFile } from 'node:child_process';

function localDateTime(iso) {
  const date = new Date(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function formatMarkup(value) {
  if (value == null) return '?%';
  const rounded = Number.isInteger(value) ? value : Math.round(value * 10) / 10;
  return `${rounded >= 0 ? '+' : ''}${rounded}%`;
}

export function formatAlert(alert) {
  const price = alert.price == null ? '$?' : `$${alert.price}`;
  const msrp = alert.msrp == null ? '' : ` (MSRP $${alert.msrp})`;
  const url = alert.productUrl ?? '(no link)';
  const confidence = alert.confidence === 'high' ? '[high]' : '[unverified]';
  const ended = alert.endedAt ? '  [sold out]' : '';
  return `${localDateTime(alert.detectedAt)}  ${alert.retailer.padEnd(14)} ${alert.title}  ${price}${msrp}  ${formatMarkup(alert.markupPct)}  ${url}  ${confidence}${ended}`;
}

export function makeNotifier({ macNotify = true, log = console.log } = {}) {
  const useOsascript = macNotify && process.platform === 'darwin';

  return function notify(alert) {
    log(formatAlert(alert));
    if (!useOsascript) return;

    const price = alert.price == null ? 'price unknown' : `$${alert.price}`;
    const body = `${alert.retailer || 'Retailer'}: ${price}`;
    // Alert titles are untrusted, so they travel as argv and never touch a shell.
    // A failed osascript (no GUI session, notifications off) must not stop the watcher.
    execFile(
      'osascript',
      [
        '-e',
        'on run argv',
        '-e',
        'display notification (item 2 of argv) with title (item 1 of argv)',
        '-e',
        'end run',
        alert.title,
        body,
      ],
      () => {},
    );
  };
}
