import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startDaemon } from '../src/daemon-client.mjs';

// A stand-in daemon that speaks the same line protocol, so the client can be
// tested without a browser. The mode is baked into the script so parallel
// tests never share mutable state.
function fakeDaemonSource(mode) {
  return `
import { createInterface } from 'node:readline';

const mode = ${JSON.stringify(mode)};

if (mode === 'crash-on-start') {
  process.stderr.write('boom\\n');
  process.exit(3);
}

process.stdout.write(JSON.stringify({ type: 'ready' }) + '\\n');

if (mode === 'silent') {
  // Read forever and never answer.
  createInterface({ input: process.stdin }).on('line', () => {});
} else {
  const rl = createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    const request = JSON.parse(line);
    if (mode === 'crash-on-observe') process.exit(4);
    if (request.op === 'quit') {
      process.stdout.write(JSON.stringify({ id: request.id, ok: true, quit: true }) + '\\n');
      process.exit(0);
    }
    if (request.op === 'ping') {
      process.stdout.write(JSON.stringify({ id: request.id, ok: true, pong: true }) + '\\n');
      return;
    }
    if (request.op === 'observe') {
      if (request.watch.id === 'explode') {
        process.stdout.write(JSON.stringify({ id: request.id, ok: false, error: 'watch exploded' }) + '\\n');
        return;
      }
      process.stdout.write(
        JSON.stringify({
          id: request.id,
          ok: true,
          observation: { id: request.watch.id, availability: 'IN_STOCK', price: 179.99 },
        }) + '\\n',
      );
      return;
    }
    process.stdout.write(JSON.stringify({ id: request.id, ok: false, error: 'unknown op' }) + '\\n');
  });
}
`;
}

async function fakeDaemonPath(t, mode = 'normal') {
  const dir = await mkdtemp(join(tmpdir(), 'poke-daemon-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'fake-daemon.mjs');
  await writeFile(path, fakeDaemonSource(mode));
  return path;
}

function clientFor(scriptPath, overrides = {}) {
  return startDaemon({
    pythonPath: process.execPath,
    scriptPath,
    interpreterArgs: [],
    timeoutMs: 5000,
    log: () => {},
    ...overrides,
  });
}

test('observe returns the observation the daemon produced', async (t) => {
  const client = clientFor(await fakeDaemonPath(t));
  try {
    const observation = await client.observe({ id: 'pc-upc-day' });
    assert.equal(observation.id, 'pc-upc-day');
    assert.equal(observation.availability, 'IN_STOCK');
    assert.equal(observation.price, 179.99);
  } finally {
    await client.close();
  }
});

test('a daemon error rejects the request with its message', async (t) => {
  const client = clientFor(await fakeDaemonPath(t));
  try {
    await assert.rejects(client.observe({ id: 'explode' }), /watch exploded/);
  } finally {
    await client.close();
  }
});

test('concurrent requests each get their own reply', async (t) => {
  const client = clientFor(await fakeDaemonPath(t));
  try {
    const observations = await Promise.all([
      client.observe({ id: 'a' }),
      client.observe({ id: 'b' }),
      client.observe({ id: 'c' }),
    ]);
    assert.deepEqual(
      observations.map((o) => o.id),
      ['a', 'b', 'c'],
    );
  } finally {
    await client.close();
  }
});

test('a request in flight rejects when the daemon dies', async (t) => {
  const client = clientFor(await fakeDaemonPath(t, 'crash-on-observe'));
  try {
    await assert.rejects(client.observe({ id: 'a' }), /daemon exited/);
  } finally {
    await client.close();
  }
});

test('the client respawns a dead daemon on the next request', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'poke-daemon-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'fake-daemon.mjs');
  await writeFile(path, fakeDaemonSource('crash-on-observe'));

  const client = clientFor(path);
  try {
    await assert.rejects(client.observe({ id: 'a' }), /daemon exited/);

    // Swap in a healthy daemon at the same path, then reuse the client.
    await writeFile(path, fakeDaemonSource('normal'));
    const observation = await client.observe({ id: 'b' });
    assert.equal(observation.id, 'b');
  } finally {
    await client.close();
  }
});

test('a daemon that fails to start rejects with its exit status', async (t) => {
  const client = clientFor(await fakeDaemonPath(t, 'crash-on-start'));
  try {
    await assert.rejects(client.ping(), /daemon exited/);
  } finally {
    await client.close();
  }
});

test('a request times out when the daemon never answers', async (t) => {
  const client = clientFor(await fakeDaemonPath(t, 'silent'), { timeoutMs: 50 });
  try {
    await assert.rejects(client.ping(), /timed out/);
  } finally {
    await client.close();
  }
});

test('close does not wait for a daemon that never answers', async (t) => {
  const client = clientFor(await fakeDaemonPath(t, 'silent'), { timeoutMs: 50 });
  const started = Date.now();
  await client.close();
  assert.ok(Date.now() - started < 2000, 'close waited for a silent daemon');
});

test('a request after close is refused', async (t) => {
  const client = clientFor(await fakeDaemonPath(t));
  await client.close();
  await assert.rejects(client.observe({ id: 'a' }), /closed/);
});
