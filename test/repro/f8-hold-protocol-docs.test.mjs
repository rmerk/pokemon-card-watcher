import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { startDaemon } from '../../src/daemon-client.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

// A browser-free stand-in daemon in the style of test/daemon-client.test.mjs.
// It speaks the line protocol and appends every request it receives to a
// capture file, so the test can show exactly what the client sent.
function fakeHoldDaemonSource(capturePath) {
  return `
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const capturePath = ${JSON.stringify(capturePath)};

process.stdout.write(JSON.stringify({ type: 'ready' }) + '\\n');

const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const request = JSON.parse(line);
  appendFileSync(capturePath, JSON.stringify(request) + '\\n');
  if (request.op === 'quit') {
    process.stdout.write(JSON.stringify({ id: request.id, ok: true, quit: true }) + '\\n');
    process.exit(0);
  }
  if (request.op === 'hold:start') {
    process.stdout.write(JSON.stringify({ id: request.id, ok: true, signals: { state: 'QUEUED' } }) + '\\n');
    return;
  }
  if (request.op === 'hold:poll') {
    process.stdout.write(JSON.stringify({ id: request.id, ok: true, signals: { state: 'ADMITTED' } }) + '\\n');
    return;
  }
  if (request.op === 'hold:stop') {
    process.stdout.write(JSON.stringify({ id: request.id, ok: true, stopped: request.holdId }) + '\\n');
    return;
  }
  process.stdout.write(JSON.stringify({ id: request.id, ok: false, error: 'unknown op' }) + '\\n');
});
`;
}

async function capturedHoldRequests(t) {
  const dir = await mkdtemp(join(tmpdir(), 'poke-hold-repro-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const scriptPath = join(dir, 'fake-hold-daemon.mjs');
  const capturePath = join(dir, 'captured-requests.jsonl');
  await writeFile(scriptPath, fakeHoldDaemonSource(capturePath));

  const client = startDaemon({
    pythonPath: process.execPath,
    scriptPath,
    interpreterArgs: [],
    timeoutMs: 5000,
    log: () => {},
  });

  try {
    await client.holdStart('pc-upc-day', 'https://example.com/product/1');
    await client.holdPoll('pc-upc-day');
    await client.holdStop('pc-upc-day');
  } finally {
    await client.close();
  }

  const lines = (await readFile(capturePath, 'utf8')).split('\n').filter((line) => line !== '');
  return lines
    .map((line) => JSON.parse(line))
    .filter((request) => typeof request.op === 'string' && request.op.startsWith('hold:'));
}

// The protocol block is illustrative JSON with {...} and [...] placeholders,
// so normalize those before parsing each request line.
function parseProtocolExamples(markdown) {
  const sectionStart = markdown.indexOf('## Daemon protocol');
  assert.notEqual(sectionStart, -1, 'docs/reference.md should document the daemon protocol');
  const fenceStart = markdown.indexOf('```json', sectionStart);
  assert.notEqual(fenceStart, -1, 'the daemon protocol section should carry a json block');
  const bodyStart = markdown.indexOf('\n', fenceStart) + 1;
  const fenceEnd = markdown.indexOf('```', bodyStart);
  assert.notEqual(fenceEnd, -1, 'the daemon protocol json block should be closed');
  return markdown
    .slice(bodyStart, fenceEnd)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .map((line) => {
      const normalized = line.replace(/\{\.\.\.\}/g, '{}').replace(/\[\.\.\.\]/g, '[]');
      return { line, example: JSON.parse(normalized) };
    });
}

test('the hold client sends holdId and url, never watch or watchId', async (t) => {
  const requests = await capturedHoldRequests(t);
  console.log(`captured hold requests: ${JSON.stringify(requests, null, 2)}`);

  assert.deepEqual(requests.map((request) => request.op), ['hold:start', 'hold:poll', 'hold:stop']);

  const [start, poll, stop] = requests;

  assert.equal(start.holdId, 'pc-upc-day', 'hold:start should send holdId');
  assert.equal(start.url, 'https://example.com/product/1', 'hold:start should send url');
  assert.ok(!Object.hasOwn(start, 'watch'), 'hold:start must not send a watch key');
  assert.ok(!Object.hasOwn(start, 'watchId'), 'hold:start must not send a watchId key');

  assert.equal(poll.holdId, 'pc-upc-day', 'hold:poll should send holdId');
  assert.ok(!Object.hasOwn(poll, 'watchId'), 'hold:poll must not send a watchId key');
  assert.ok(!Object.hasOwn(poll, 'watch'), 'hold:poll must not send a watch key');

  assert.equal(stop.holdId, 'pc-upc-day', 'hold:stop should send holdId');
  assert.ok(!Object.hasOwn(stop, 'watchId'), 'hold:stop must not send a watchId key');
  assert.ok(!Object.hasOwn(stop, 'watch'), 'hold:stop must not send a watch key');
});

test('the docs hold protocol examples match the keys the daemon reads', async () => {
  const markdown = await readFile(join(repoRoot, 'docs', 'reference.md'), 'utf8');
  const requests = parseProtocolExamples(markdown).filter(
    ({ example }) => typeof example.op === 'string',
  );

  const startExamples = requests.filter(({ example }) => example.op === 'hold:start');
  const pollExamples = requests.filter(({ example }) => example.op === 'hold:poll');
  const stopExamples = requests.filter(({ example }) => example.op === 'hold:stop');

  assert.ok(startExamples.length > 0, 'docs should document a hold:start request');
  assert.ok(pollExamples.length > 0, 'docs should document a hold:poll request');
  assert.ok(stopExamples.length > 0, 'docs should document a hold:stop request');

  const violations = [];
  for (const { line, example } of startExamples) {
    if (!Object.hasOwn(example, 'holdId')) violations.push(`hold:start example lacks holdId: ${line}`);
    if (!Object.hasOwn(example, 'url')) violations.push(`hold:start example lacks url: ${line}`);
    if (Object.hasOwn(example, 'watch')) violations.push(`hold:start example carries a watch key: ${line}`);
  }
  for (const { line, example } of [...pollExamples, ...stopExamples]) {
    if (!Object.hasOwn(example, 'holdId')) violations.push(`${example.op} example lacks holdId: ${line}`);
    if (Object.hasOwn(example, 'watchId')) violations.push(`${example.op} example carries a watchId key: ${line}`);
  }

  assert.deepEqual(
    violations,
    [],
    'docs/reference.md hold examples must match the fetcher/daemon.py dispatch keys',
  );
});

test('the daemon dispatch reads holdId and url for the hold ops', async () => {
  const source = await readFile(join(repoRoot, 'fetcher', 'daemon.py'), 'utf8');

  const startBlock = source.match(/if op == "hold:start":([\s\S]*?)(?=if op == "hold:poll":)/);
  assert.ok(startBlock, 'fetcher/daemon.py should dispatch hold:start');
  assert.match(startBlock[1], /request\["holdId"\]/, 'hold:start should read request["holdId"]');
  assert.match(startBlock[1], /request\["url"\]/, 'hold:start should read request["url"]');

  const pollBlock = source.match(/if op == "hold:poll":([\s\S]*?)(?=if op == "hold:stop":)/);
  assert.ok(pollBlock, 'fetcher/daemon.py should dispatch hold:poll');
  assert.match(pollBlock[1], /request\["holdId"\]/, 'hold:poll should read request["holdId"]');

  const stopBlock = source.match(/if op == "hold:stop":([\s\S]*?)(?=if op == "checkout":)/);
  assert.ok(stopBlock, 'fetcher/daemon.py should dispatch hold:stop');
  assert.match(stopBlock[1], /request\["holdId"\]/, 'hold:stop should read request["holdId"]');
});
