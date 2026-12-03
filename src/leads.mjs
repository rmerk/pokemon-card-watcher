import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

const MAX_SEEN = 500;
const PREVIEW_LENGTH = 160;

function oneLine(value) {
  return String(value)
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function matchKeyword(text, keywords) {
  const haystack = text.toLowerCase();
  for (const keyword of keywords) {
    const needle = keyword.toLowerCase();
    if (needle !== '' && haystack.includes(needle)) return needle;
  }
  return null;
}

function compareIdsNewestFirst(a, b) {
  // X status ids grow with time, so a numeric sort is newest first. A
  // non-numeric id keeps the order it arrived in.
  try {
    const left = BigInt(a);
    const right = BigInt(b);
    if (left === right) return 0;
    return left > right ? -1 : 1;
  } catch {
    return 0;
  }
}

function compareNewestFirst(a, b) {
  return compareIdsNewestFirst(a.id, b.id);
}

export function selectNewPosts(posts, seenIds, keywords) {
  const seen = new Set(seenIds);
  const needles = keywords
    .map((keyword) => keyword.toLowerCase())
    .filter((keyword) => keyword !== '');
  const picked = [];

  for (const post of posts) {
    if (seen.has(post.id) || matchKeyword(post.text, needles) === null) continue;
    seen.add(post.id);
    picked.push(post);
  }

  return picked.sort(compareNewestFirst);
}

function parsePost(post, index) {
  if (post === null || typeof post !== 'object' || Array.isArray(post)) {
    throw new Error(`Lead fetcher returned posts[${index}] that is not an object`);
  }
  for (const field of ['id', 'at', 'text', 'url']) {
    if (typeof post[field] !== 'string') {
      throw new Error(`Lead fetcher returned posts[${index}].${field} that is not a string`);
    }
  }
  return { id: post.id, at: post.at, text: post.text, url: post.url };
}

export function parseLeadPosts(payload) {
  if (payload?.ok !== true) {
    throw new Error(`Lead fetcher reported failure: ${payload?.error ?? 'unknown error'}`);
  }
  if (!Array.isArray(payload.posts)) {
    throw new Error('Lead fetcher returned posts that are not an array');
  }
  return payload.posts.map(parsePost);
}

function isLeadState(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Array.isArray(value.seen) &&
    value.seen.every((id) => typeof id === 'string')
  );
}

async function loadSeen(path, log) {
  let text;
  try {
    text = await readFile(path, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }

  let value;
  try {
    value = JSON.parse(text);
  } catch {
    log(`Lead state ${path} is not valid JSON. Seeding it from this check.`);
    return [];
  }
  if (!isLeadState(value)) {
    log(`Lead state ${path} does not hold a seen list. Seeding it from this check.`);
    return [];
  }
  return value.seen;
}

function capSeen(ids) {
  return [...new Set(ids)].sort(compareIdsNewestFirst).slice(0, MAX_SEEN);
}

async function saveSeen(path, seen) {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(tmp, JSON.stringify({ seen }, null, 2) + '\n');
  await rename(tmp, path);
}

export async function runLeadFeed({
  fetchPosts,
  notifier,
  statePath,
  keywords,
  log = console.log,
  now = () => new Date(),
}) {
  const seen = await loadSeen(statePath, log);

  let posts;
  try {
    posts = await fetchPosts();
  } catch (err) {
    log(`Lead fetch failed: ${err?.message ?? err}`);
    return;
  }

  const matching = selectNewPosts(posts, seen, keywords);
  const seeded = seen.length === 0;

  if (seeded) {
    const newest = matching[0];
    if (newest === undefined) {
      log('Lead feed seeded with 0 matching posts.');
    } else {
      log(
        `Lead feed seeded with ${matching.length} matching posts. Newest: ` +
          `${matchKeyword(newest.text, keywords)}  ` +
          `${oneLine(newest.text.slice(0, PREVIEW_LENGTH))}  ${newest.url}`,
      );
    }
  } else {
    for (const post of matching) {
      await notifier({ checkedAt: now(), keyword: matchKeyword(post.text, keywords), post });
    }
  }

  await saveSeen(statePath, capSeen([...posts.map((post) => post.id), ...seen]));
}
