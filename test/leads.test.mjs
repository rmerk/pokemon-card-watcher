import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parseLeadPosts, runLeadFeed, selectNewPosts } from '../src/leads.mjs';

const KEYWORDS = ['target', 'walmart'];
const CHECKED_AT = new Date('2026-12-03T10:00:00.000Z');

function post(id, text, overrides = {}) {
  return {
    id,
    at: 'Dec 3, 2026 · 10:15 AM UTC',
    text,
    url: `https://nitter.tiekoetter.is/PokemonRestocks/status/${id}#m`,
    ...overrides,
  };
}

async function tempStatePath(t) {
  const dir = await mkdtemp(join(tmpdir(), 'poke-leads-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, 'leads.json');
}

async function readSeen(path) {
  return JSON.parse(await readFile(path, 'utf8')).seen;
}

function check({ statePath, fetchPosts, notifier = () => {}, keywords = KEYWORDS, logs = [] }) {
  return runLeadFeed({
    fetchPosts,
    notifier,
    statePath,
    keywords,
    log: (line) => logs.push(line),
    now: () => CHECKED_AT,
  });
}

test('selectNewPosts keeps only posts that match a keyword, ignoring case', () => {
  const posts = [
    post('4', 'TARGET has the 30th UPC'),
    post('3', 'A quiet day at Best Buy'),
    post('2', 'Walmart restocked the bundle'),
    post('1', 'Pokemon Center queue is open'),
  ];

  assert.deepEqual(
    selectNewPosts(posts, [], KEYWORDS).map((item) => item.id),
    ['4', '2'],
  );
});

test('selectNewPosts skips ids that are already seen', () => {
  const posts = [post('3', 'Target restock'), post('2', 'Target restock')];

  assert.deepEqual(
    selectNewPosts(posts, ['3'], KEYWORDS).map((item) => item.id),
    ['2'],
  );
});

test('selectNewPosts returns a duplicated post only once', () => {
  const posts = [post('2', 'Target restock'), post('2', 'Target restock')];

  assert.deepEqual(
    selectNewPosts(posts, [], KEYWORDS).map((item) => item.id),
    ['2'],
  );
});

test('selectNewPosts returns the newest matching post first even when the fetcher is out of order', () => {
  const posts = [
    post('1990000000000000002', 'Target restock'),
    post('1990000000000000004', 'Walmart restock'),
    post('1990000000000000003', 'Target restock'),
    post('1990000000000000001', 'Walmart restock'),
  ];

  assert.deepEqual(
    selectNewPosts(posts, [], KEYWORDS).map((item) => item.id),
    [
      '1990000000000000004',
      '1990000000000000003',
      '1990000000000000002',
      '1990000000000000001',
    ],
  );
});

test('the first run seeds the state silently and logs the count and newest matching post', async (t) => {
  const statePath = await tempStatePath(t);
  const notified = [];
  const logs = [];
  const posts = [
    post('3', 'Target restock online'),
    post('2', 'Best Buy restock online'),
    post('1', 'Walmart restock online'),
  ];

  await check({
    statePath,
    fetchPosts: async () => posts,
    notifier: (lead) => notified.push(lead),
    logs,
  });

  assert.deepEqual(notified, []);
  assert.deepEqual(await readSeen(statePath), ['3', '2', '1']);
  assert.ok(logs.some((line) => line.includes('2 matching posts')), logs.join('\n'));
  assert.ok(logs.some((line) => line.includes('Target restock online')), logs.join('\n'));
});

test('a later run notifies each new matching post and records every fetched id', async (t) => {
  const statePath = await tempStatePath(t);
  await writeFile(statePath, JSON.stringify({ seen: ['5', '4', '3'] }));
  const notified = [];
  const posts = [
    post('7', 'Target has the 30th UPC'),
    post('6', 'A quiet day at Best Buy'),
    post('5', 'Old Target post'),
    post('4', 'Old Walmart post'),
    post('3', 'Old post'),
  ];

  await check({
    statePath,
    fetchPosts: async () => posts,
    notifier: (lead) => notified.push(lead),
  });

  assert.equal(notified.length, 1);
  assert.equal(notified[0].post.id, '7');
  assert.equal(notified[0].keyword, 'target');
  assert.deepEqual(notified[0].checkedAt, CHECKED_AT);
  assert.deepEqual(await readSeen(statePath), ['7', '6', '5', '4', '3']);
});

test('a post that was already notified never notifies again on the next run', async (t) => {
  const statePath = await tempStatePath(t);
  await writeFile(statePath, JSON.stringify({ seen: ['1'] }));
  const posts = [post('2', 'Target restock')];
  const notified = [];

  await check({
    statePath,
    fetchPosts: async () => posts,
    notifier: (lead) => notified.push(lead),
  });
  await check({
    statePath,
    fetchPosts: async () => posts,
    notifier: (lead) => notified.push(lead),
  });

  assert.equal(notified.length, 1);
  assert.equal(notified[0].post.id, '2');
});

test('the seen list keeps only the most recent 500 ids', async (t) => {
  const statePath = await tempStatePath(t);
  const base = 1990000000000000000n;
  const oldSeen = Array.from({ length: 500 }, (_, index) => String(base - BigInt(index)));
  await writeFile(statePath, JSON.stringify({ seen: oldSeen }));
  const posts = [post(String(base + 2n), 'Target restock'), post(String(base + 1n), 'Walmart restock')];

  await check({ statePath, fetchPosts: async () => posts });

  const seen = await readSeen(statePath);
  assert.equal(seen.length, 500);
  assert.deepEqual(seen.slice(0, 2), [String(base + 2n), String(base + 1n)]);
  assert.equal(seen.includes(oldSeen.at(-1)), false);
  assert.equal(seen.includes(oldSeen.at(-2)), false);
  assert.equal(seen.includes(oldSeen.at(-3)), true);
});

test('a pinned post older than the 500 newest notifies once, not every run', async (t) => {
  const statePath = await tempStatePath(t);
  await writeFile(statePath, JSON.stringify({ seen: [] }));
  const base = 1990000000000000000n;
  const pinned = post(String(base - 1000n), 'Target restock pinned');
  const newer = Array.from({ length: 500 }, (_, index) =>
    post(String(base + BigInt(500 - index)), 'Best Buy restock'),
  );
  const posts = [pinned, ...newer];
  const notified = [];

  await check({ statePath, fetchPosts: async () => posts, notifier: (lead) => notified.push(lead) });
  await check({ statePath, fetchPosts: async () => posts, notifier: (lead) => notified.push(lead) });

  assert.equal(notified.length, 1);
  assert.equal(notified[0].post.id, pinned.id);
});

test('a fetch failure logs and leaves the state file untouched', async (t) => {
  const statePath = await tempStatePath(t);
  const before = JSON.stringify({ seen: ['2', '1'] }, null, 2) + '\n';
  await writeFile(statePath, before);
  const notified = [];
  const logs = [];

  await check({
    statePath,
    fetchPosts: async () => {
      throw new Error('the mirror is down');
    },
    notifier: (lead) => notified.push(lead),
    logs,
  });

  assert.deepEqual(notified, []);
  assert.equal(await readFile(statePath, 'utf8'), before);
  assert.ok(logs.some((line) => line.includes('the mirror is down')), logs.join('\n'));
});

test('runLeadFeed reports a failed fetch instead of throwing', async (t) => {
  const statePath = await tempStatePath(t);
  const result = await runLeadFeed({
    fetchPosts: async () => {
      throw new Error('the mirror is down');
    },
    notifier: () => {},
    statePath,
    keywords: KEYWORDS,
    log: () => {},
  });

  assert.equal(result?.failed, true);
});

test('runLeadFeed reports a failed state save without throwing', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'poke-leads-'));
  const statePath = join(dir, 'leads.json');
  await writeFile(statePath, JSON.stringify({ seen: ['1'] }));
  t.after(async () => {
    await chmod(dir, 0o700);
    await rm(dir, { recursive: true, force: true });
  });
  await chmod(dir, 0o500);

  const result = await runLeadFeed({
    fetchPosts: async () => [post('2', 'Target restock')],
    notifier: () => {},
    statePath,
    keywords: KEYWORDS,
    log: () => {},
  });

  assert.equal(result?.failed, true);
});

test('a valid empty seen list does not reseed, so new posts still notify', async (t) => {
  const statePath = await tempStatePath(t);
  await writeFile(statePath, JSON.stringify({ seen: [] }));
  const notified = [];

  await check({
    statePath,
    fetchPosts: async () => [post('1', 'Target restock')],
    notifier: (lead) => notified.push(lead),
  });

  assert.equal(notified.length, 1);
  assert.equal(notified[0].post.id, '1');
});

test('a failed lead-state save does not re-notify the same posts', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'poke-leads-'));
  const statePath = join(dir, 'leads.json');
  await writeFile(statePath, JSON.stringify({ seen: ['1'] }));
  t.after(async () => {
    await chmod(dir, 0o700);
    await rm(dir, { recursive: true, force: true });
  });
  const notified = [];
  const notifiedIds = new Set();
  const posts = [post('2', 'Target restock')];
  const run = () =>
    runLeadFeed({
      fetchPosts: async () => posts,
      notifier: (lead) => notified.push(lead),
      statePath,
      keywords: KEYWORDS,
      notified: notifiedIds,
      log: () => {},
    });

  await chmod(dir, 0o500);
  const failed = await run();
  assert.equal(failed.failed, true);
  await chmod(dir, 0o700);
  await run();

  assert.equal(notified.length, 1);
  assert.equal(notified[0].post.id, '2');
});

test('parseLeadPosts rejects a failed payload, a non-string field, and a non-numeric id', () => {
  assert.throws(() => parseLeadPosts({ ok: false, error: 'no timeline' }), /no timeline/);
  for (const field of ['id', 'at', 'text', 'url']) {
    const broken = { ...post('1', 'Target restock'), [field]: 1 };
    assert.throws(
      () => parseLeadPosts({ ok: true, posts: [broken] }),
      new RegExp(`posts\\[0\\]\\.${field}`),
    );
  }
  assert.throws(
    () => parseLeadPosts({ ok: true, posts: [post('not-a-number', 'Target restock')] }),
    /numeric status id/,
  );
});
