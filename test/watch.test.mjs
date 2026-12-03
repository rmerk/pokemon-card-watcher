import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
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
        } catch {}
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

function answerWithToolError(res, request, text) {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(
    JSON.stringify({
      jsonrpc: '2.0',
      id: request?.id,
      result: { isError: true, content: [{ type: 'text', text }] },
    }),
  );
}

function answerWithRpcError(res, request, message) {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ jsonrpc: '2.0', id: request?.id, error: { code: -32000, message } }));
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

test('runWatcher stops on a tool error instead of retrying it', async (t) => {
  let calls = 0;
  const { server, endpoint } = await startServer(({ res, body }) => {
    calls++;
    answerWithToolError(res, body, 'tier_required: wait_for_drop needs a Live key');
  });
  const stateDir = await mkdtemp(join(tmpdir(), 'poke-watch-'));
  t.after(() => stopServer(server, stateDir));

  const sleeps = [];
  await assert.rejects(
    runWatcher({
      client: makeClient({ key: 'bjs_test', endpoint }),
      notifier: () => {},
      statePath: join(stateDir, 'watch.json'),
      config: readConfig({}),
      iterations: 3,
      sleep: async (ms) => sleeps.push(ms),
    }),
    /tier_required/,
  );

  assert.equal(calls, 1);
  assert.deepEqual(sleeps, []);
});

test('runWatcher stops on a JSON-RPC error instead of retrying it', async (t) => {
  let calls = 0;
  const { server, endpoint } = await startServer(({ res, body }) => {
    calls++;
    answerWithRpcError(res, body, 'tier_required: wait_for_drop needs a Live key');
  });
  const stateDir = await mkdtemp(join(tmpdir(), 'poke-watch-'));
  t.after(() => stopServer(server, stateDir));

  await assert.rejects(
    runWatcher({
      client: makeClient({ key: 'bjs_test', endpoint }),
      notifier: () => {},
      statePath: join(stateDir, 'watch.json'),
      config: readConfig({}),
      iterations: 3,
      sleep: async () => {},
    }),
    /tier_required/,
  );

  assert.equal(calls, 1);
});

test('runWatcher retries a 500 and then succeeds', async (t) => {
  let calls = 0;
  const { server, endpoint } = await startServer(({ res, body }) => {
    calls++;
    if (calls === 1) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'temporary' } }));
      return;
    }
    answerWithPayload(res, body, { alerts: [], cursor: 3, timedOut: true });
  });
  const stateDir = await mkdtemp(join(tmpdir(), 'poke-watch-'));
  t.after(() => stopServer(server, stateDir));

  const sleeps = [];
  await runWatcher({
    client: makeClient({ key: 'bjs_test', endpoint }),
    notifier: () => {},
    statePath: join(stateDir, 'watch.json'),
    config: readConfig({}),
    iterations: 2,
    sleep: async (ms) => sleeps.push(ms),
  });

  assert.equal(calls, 2);
  assert.deepEqual(sleeps, [5000]);
});

test('runWatcher explains a 403 as an account or plan problem, not a bad key', async (t) => {
  const { server, endpoint } = await startServer(({ res }) => {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'account_inactive' } }));
  });
  const stateDir = await mkdtemp(join(tmpdir(), 'poke-watch-'));
  t.after(() => stopServer(server, stateDir));

  await assert.rejects(
    runWatcher({
      client: makeClient({ key: 'bjs_test', endpoint }),
      notifier: () => {},
      statePath: join(stateDir, 'watch.json'),
      config: readConfig({}),
      iterations: 2,
    }),
    (err) => {
      assert.match(err.message, /account|plan/i);
      assert.doesNotMatch(err.message, /BUJUS_API_KEY/);
      return true;
    },
  );
});

test('runWatcher retries a failed notification with the old cursor', async (t) => {
  const cursors = [];
  const { server, endpoint } = await startServer(({ res, body }) => {
    cursors.push(body?.params?.arguments?.cursor);
    answerWithPayload(res, body, { alerts: [ROW_A, ROW_B], cursor: 2, timedOut: false });
  });
  const stateDir = await mkdtemp(join(tmpdir(), 'poke-watch-'));
  t.after(() => stopServer(server, stateDir));

  const statePath = join(stateDir, 'watch.json');
  const notified = [];
  const logs = [];
  const sleeps = [];
  let threw = false;

  await runWatcher({
    client: makeClient({ key: 'bjs_test', endpoint }),
    notifier: (alert) => {
      if (alert.id === 'drop-b' && !threw) {
        threw = true;
        throw new Error('notifier exploded on drop-b');
      }
      notified.push(alert.id);
    },
    statePath,
    config: readConfig({}),
    iterations: 2,
    log: (line) => logs.push(line),
    sleep: async (ms) => sleeps.push(ms),
  });

  assert.deepEqual(notified, ['drop-a', 'drop-b']);
  assert.equal(JSON.parse(await readFile(statePath, 'utf8')), 2);
  assert.ok(logs.some((line) => line.startsWith('notification failed: notifier exploded on drop-b')));
  assert.equal(logs.some((line) => line.startsWith('wait_for_drop failed')), false);
  assert.equal(sleeps.length, 1);
  assert.deepEqual(cursors, [undefined, undefined]);
});

test('runWatcher awaits an async notifier rejection and retries', async (t) => {
  const { server, endpoint } = await startServer(({ res, body }) => {
    answerWithPayload(res, body, { alerts: [ROW_A, ROW_B], cursor: 2, timedOut: false });
  });
  const stateDir = await mkdtemp(join(tmpdir(), 'poke-watch-'));
  t.after(() => stopServer(server, stateDir));

  const statePath = join(stateDir, 'watch.json');
  const notified = [];
  let threw = false;

  await runWatcher({
    client: makeClient({ key: 'bjs_test', endpoint }),
    notifier: async (alert) => {
      if (alert.id === 'drop-b' && !threw) {
        threw = true;
        throw new Error('async notifier failed');
      }
      notified.push(alert.id);
    },
    statePath,
    config: readConfig({}),
    iterations: 2,
    log: () => {},
    sleep: async () => {},
  });

  assert.deepEqual(notified, ['drop-a', 'drop-b']);
  assert.equal(JSON.parse(await readFile(statePath, 'utf8')), 2);
});

test('runWatcher notifies before a state save failure and rejects naming the file', async (t) => {
  const { server, endpoint } = await startServer(({ res, body }) => {
    answerWithPayload(res, body, { alerts: [ROW_A], cursor: 1, timedOut: false });
  });
  const stateDir = await mkdtemp(join(tmpdir(), 'poke-watch-'));
  await chmod(stateDir, 0o500);
  t.after(async () => {
    await chmod(stateDir, 0o700).catch(() => {});
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await rm(stateDir, { recursive: true, force: true });
  });

  const statePath = join(stateDir, 'watch.json');
  const notified = [];

  await assert.rejects(
    runWatcher({
      client: makeClient({ key: 'bjs_test', endpoint }),
      notifier: (alert) => notified.push(alert.id),
      statePath,
      config: readConfig({}),
      iterations: 2,
      log: () => {},
      sleep: async () => {},
    }),
    (err) => {
      assert.match(err.message, /watch\.json/);
      assert.match(err.message, /EACCES|permission/i);
      return true;
    },
  );

  assert.deepEqual(notified, ['drop-a']);
});

test('runWatcher rejects a corrupt cursor file and names it', async (t) => {
  const stateDir = await mkdtemp(join(tmpdir(), 'poke-watch-'));
  t.after(() => rm(stateDir, { recursive: true, force: true }));

  const statePath = join(stateDir, 'watch.json');
  await writeFile(statePath, '{not json');

  await assert.rejects(
    runWatcher({
      client: async () => {
        throw new Error('client should not be called');
      },
      notifier: () => {},
      statePath,
      config: readConfig({}),
      iterations: 1,
    }),
    (err) => {
      assert.match(err.message, /watch\.json/);
      assert.match(err.message, /fix or delete/i);
      return true;
    },
  );
});

test('runWatcher rejects a cursor file that does not hold an integer', async (t) => {
  const stateDir = await mkdtemp(join(tmpdir(), 'poke-watch-'));
  t.after(() => rm(stateDir, { recursive: true, force: true }));

  const statePath = join(stateDir, 'watch.json');
  await writeFile(statePath, '{}');

  await assert.rejects(
    runWatcher({
      client: async () => {
        throw new Error('client should not be called');
      },
      notifier: () => {},
      statePath,
      config: readConfig({}),
      iterations: 1,
    }),
    (err) => {
      assert.match(err.message, /watch\.json/);
      assert.match(err.message, /integer/i);
      return true;
    },
  );
});

test('runWatcher logs the number of malformed alerts it skips', async (t) => {
  const { server, endpoint } = await startServer(({ res, body }) => {
    answerWithPayload(res, body, {
      alerts: [ROW_A, { id: 'broken' }, null],
      cursor: 1,
      timedOut: false,
    });
  });
  const stateDir = await mkdtemp(join(tmpdir(), 'poke-watch-'));
  t.after(() => stopServer(server, stateDir));

  const logs = [];
  const notified = [];
  await runWatcher({
    client: makeClient({ key: 'bjs_test', endpoint }),
    notifier: (alert) => notified.push(alert.id),
    statePath: join(stateDir, 'watch.json'),
    config: readConfig({}),
    iterations: 1,
    log: (line) => logs.push(line),
    sleep: async () => {},
  });

  assert.deepEqual(notified, ['drop-a']);
  assert.ok(logs.includes('skipped 2 malformed alert(s)'));
});

test('runWatcher dedupes within one response beyond the bounded seen set', async (t) => {
  const alerts = Array.from({ length: 1001 }, (_, i) => ({ ...ROW_A, id: `drop-${i}` }));
  alerts.push({ ...alerts[0] });
  const { server, endpoint } = await startServer(({ res, body }) => {
    answerWithPayload(res, body, { alerts, cursor: 1001, timedOut: false });
  });
  const stateDir = await mkdtemp(join(tmpdir(), 'poke-watch-'));
  t.after(() => stopServer(server, stateDir));

  const notified = [];
  await runWatcher({
    client: makeClient({ key: 'bjs_test', endpoint }),
    notifier: (alert) => notified.push(alert.id),
    statePath: join(stateDir, 'watch.json'),
    config: readConfig({}),
    iterations: 1,
    log: () => {},
    sleep: async () => {},
  });

  assert.equal(notified.length, 1001);
  assert.equal(notified.filter((id) => id === 'drop-0').length, 1);
});
