// Prove the hold path against a fixture waiting room.
//
// The room shows a queue position, then admits the session by changing its own
// DOM. The server counts requests, so a reload would show up as a second hit.
// A real drop is the only other way to see this, and a drop is not scheduled.

import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { startDaemon } from '../src/daemon-client.mjs';
import { readConfig } from '../src/config.mjs';
import { runHold } from '../src/hold-cli.mjs';
import { HOLD_STATE } from '../src/hold.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

const QUEUE_HTML = `<!doctype html><html><head><title>Waiting room</title>
<link rel="icon" href="data:,"></head><body>
<div>You are in line. 3,400 people ahead of you. Please do not refresh this
page; you will be let in automatically.</div>
<script>
setTimeout(() => {
  document.body.innerHTML =
    '<h1>Fixture Widget</h1><p>$75.00. In stock and ready to ship.</p>' +
    '<button>Add to cart</button>';
}, 6000);
</script></body></html>`;

let hits = 0;
const server = createServer((req, res) => {
  if (req.url?.startsWith('/queue')) hits += 1;
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(QUEUE_HTML);
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const url = `http://127.0.0.1:${port}/queue`;

const config = readConfig({});
const daemon = startDaemon({
  pythonPath: config.pythonPath,
  scriptPath: `${ROOT}fetcher/daemon.py`,
  log: () => {},
});

const states = [];
let result;

// Pausing the watcher frees the seat, but CloakBrowser holds a closed session
// for a few minutes. Wait it out instead of failing the proof on a busy seat.
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function startWhenSeatFrees(id, target) {
  const deadline = Date.now() + 12 * 60 * 1000;
  for (;;) {
    try {
      return await daemon.holdStart(id, target);
    } catch (err) {
      const busy = /seat cooldown|session limit reached/i.test(err.message);
      if (!busy || Date.now() > deadline) throw err;
      console.log('seat still busy; retrying in 20s');
      await sleep(20000);
    }
  }
}

try {
  result = await runHold({
    holdId: 'fixture-hold',
    url,
    start: startWhenSeatFrees,
    poll: (id) => daemon.holdPoll(id),
    stop: (id) => daemon.holdStop(id),
    pollMs: 500,
    iterations: 40,
    log: () => {},
    onTransition: ({ current }) => states.push(current.state),
  });
} finally {
  await daemon.close();
  server.close();
}

const reloaded = hits !== 1;
const ok =
  result?.state === HOLD_STATE.ADMITTED &&
  states[0] === HOLD_STATE.QUEUED &&
  states.includes(HOLD_STATE.ADMITTED) &&
  !reloaded;

console.log(`states: ${states.join(' -> ')}`);
console.log(`page requests: ${hits} (a reload would be 2)`);
console.log(
  ok
    ? 'PROVEN: the hold sat in the queue without reloading and saw admission'
    : `NOT PROVEN: final=${result?.state} hits=${hits} states=${states.join(',')}`,
);
process.exit(ok ? 0 : 1);
