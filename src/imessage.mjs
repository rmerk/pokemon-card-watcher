import { execFile } from 'node:child_process';
import { isBuyable } from './product.mjs';
import { oneLine, preview } from './text.mjs';

export function formatLiveText({ next }) {
  const price = next.price == null ? 'price unknown' : `$${next.price}`;
  return `LIVE ${oneLine(next.label ?? next.id)}  ${price}  ${oneLine(next.url ?? '')}`;
}

export function formatLeadText({ keyword, post }) {
  return `LEAD ${oneLine(keyword)}  ${preview(post.text)}  ${oneLine(post.url)}`;
}

export function formatSearchText({ entry, product }) {
  const price = product.price == null ? 'price unknown' : `$${product.price}`;
  return `FOUND ${oneLine(entry.label)}  ${price}  ${oneLine(product.title)}  ${oneLine(product.url)}`;
}

// Text is untrusted, so it travels as argv and never touches a shell.
// The -- stops osascript from reading the text as options.
export function sendText({ to, text, log = console.log, exec = execFile }) {
  exec(
    'osascript',
    [
      '-e',
      'on run argv',
      '-e',
      'tell application "Messages"',
      '-e',
      'set targetService to 1st account whose service type = iMessage',
      '-e',
      'set targetBuddy to participant (item 1 of argv) of targetService',
      '-e',
      'send (item 2 of argv) to targetBuddy',
      '-e',
      'end tell',
      '-e',
      'end run',
      '--',
      to,
      text,
    ],
    (err) => {
      if (err) log('iMessage send failed: ' + err.message);
    },
  );
}

export function makeLiveTexter({ to, log = console.log, send = sendText } = {}) {
  if (!to) return () => {};

  return function textLive(change) {
    const { previous, next } = change;
    if (!isBuyable(next) || isBuyable(previous)) return;
    send({ to, text: formatLiveText(change), log });
  };
}

export function makeLeadTexter({ to, enabled, log = console.log, send = sendText } = {}) {
  if (!to || !enabled) return () => {};

  return function textLead(lead) {
    send({ to, text: formatLeadText(lead), log });
  };
}

export function makeSearchTexter({ to, log = console.log, send = sendText } = {}) {
  if (!to) return () => {};

  return function textSearch(match) {
    send({ to, text: formatSearchText(match), log });
  };
}
