import { execFile } from 'node:child_process';
import { isInStock } from './product.mjs';
import { oneLine } from './text.mjs';

export function formatLiveText({ next }) {
  const price = next.offer?.price == null ? 'price unknown' : `$${next.offer.price}`;
  return `LIVE ${oneLine(next.label)}  ${price}  ${next.url}`;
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
    if (!isInStock(next.offer) || isInStock(previous.offer)) return;
    send({ to, text: formatLiveText(change), log });
  };
}
