import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readConfig } from '../src/config.mjs';
import { makeClient } from '../src/mcp.mjs';
import { runWatcher } from '../src/watch.mjs';

function startServer(handler) {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        let body = null;
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          // The handler answers even when the body is not JSON.
        }
        handler({ res, body });
      });
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, endpoint: `http://127.0.0.1:${server.address().port}/mcp` });
    });
  });
}

function answerWithPayload(res, request, payload) {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(
    JSON.stringify({
      jsonrpc: '2.0',
      id: request.id,
      result: { content: [{ type: 'text', text: JSON.stringify(payload) }] },
    }),
  );
}

const ROW_A = {
  id: 'drop-a',
  detectedAt: '2026-12-01T10:00:00.000Z',
  retailer: 'target',
  kind: 'restock',
  title: 'Pitch Black Elite Trainer Box',
  productUrl: 'https://example.com/a',
  confidence: 'high',
  endedAt: null,
  price: 59.99,
  msrp: 49.99,
  markupPct: 20,
};
const ROW_B = {
  ...ROW_A,
  id: 'drop-b',
  retailer: 'walmart',
  title: 'Prismatic Evolutions Elite Trainer Box',
};

async function stopServer(server, stateDir) {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(stateDir, { recursive: true, force: true });
}

test('runWatcher dedupes alerts and persists the advanced cursor', async (t) => {
  const requests = [];
  const { server, endpoint } = await startServer(({ res, body }) => {
    requests.push(body);
    if (requests.length === 1) {
      answerWithPayload(res, body, { alerts: [ROW_A, ROW_B, ROW_A], cursor: 7, timedOut: false });
    } else {
      answerWithPayload(res, body, { alerts: [], cursor: 8, timedOut: true });
    }
  });
  const stateDir = await mkdtemp(join(tmpdir(), 'poke-watch-'));
  t.after(() => stopServer(server, stateDir));

  const statePath = join(stateDir, 'watch.json');
  const notified = [];
  const client = makeClient({ key: 'bjs_test', endpoint });
  const config = readConfig({ POKE_QUERY: 'pitch black', POKE_RETAILER: 'target' });

  await runWatcher({
    client,
    notifier: (alert) => notified.push(alert.id),
    statePath,
    config,
    iterations: 2,
  });

  assert.deepEqual(notified, ['drop-a', 'drop-b']);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].params.name, 'wait_for_drop');
  assert.equal('cursor' in requests[0].params.arguments, false);
  assert.equal(requests[1].params.arguments.cursor, 7);
  assert.equal(requests[1].params.arguments.query, 'pitch black');
  assert.equal(requests[1].params.arguments.retailer, 'target');
  assert.equal(JSON.parse(await readFile(statePath, 'utf8')), 8);
});

test('runWatcher stops with a fatal error when the key is rejected', async (t) => {
  const { server, endpoint } = await startServer(({ res }) => {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'invalid API key' } }));
  });
  const stateDir = await mkdtemp(join(tmpdir(), 'poke-watch-'));
  t.after(() => stopServer(server, stateDir));

  const client = makeClient({ key: 'bjs_bad', endpoint });

  await assert.rejects(
    runWatcher({
      client,
      notifier: () => {},
      statePath: join(stateDir, 'watch.json'),
      config: readConfig({}),
      iterations: 2,
    }),
    /API key rejected.*BUJUS_API_KEY/s,
  );
});
