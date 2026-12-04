import { readFile } from 'node:fs/promises';
import { writeJsonAtomic } from './state-file.mjs';
import { oneLine, preview } from './text.mjs';

const MAX_SEEN = 500;

function matchKeyword(text, keywords) {
  const haystack = text.toLowerCase();
  for (const keyword of keywords) {
    const needle = keyword.toLowerCase();
    if (needle !== '' && haystack.includes(needle)) return needle;
  }
  return null;
}

// X status ids are decimal and grow with time, so a longer id is newer.
function compareIdsNewestFirst(a, b) {
  if (a.length !== b.length) return b.length - a.length;
  if (a === b) return 0;
  return a < b ? 1 : -1;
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
  if (!/^\d+$/.test(post.id)) {
    throw new Error(`Lead fetcher returned posts[${index}].id that is not a numeric status id`);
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
    if (err.code === 'ENOENT') return { seen: [], seeded: true };
    throw err;
  }

  let value;
  try {
    value = JSON.parse(text);
  } catch {
    log(`Lead state ${path} is not valid JSON. Seeding it from this check.`);
    return { seen: [], seeded: true };
  }
  if (!isLeadState(value)) {
    log(`Lead state ${path} does not hold a seen list. Seeding it from this check.`);
    return { seen: [], seeded: true };
  }
  return { seen: value.seen, seeded: false };
}

function capSeen(ids, currentIds) {
  const unique = [...new Set(ids)].sort(compareIdsNewestFirst);
  const kept = new Set(unique.slice(0, MAX_SEEN));
  for (const id of currentIds) kept.add(id);
  return [...kept].sort(compareIdsNewestFirst);
}

export async function runLeadFeed({
  fetchPosts,
  notifier,
  statePath,
  keywords,
  notified = new Set(),
  log = console.log,
  now = () => new Date(),
}) {
  const { seen, seeded } = await loadSeen(statePath, log);

  let posts;
  try {
    posts = await fetchPosts();
  } catch (err) {
    log(`Lead fetch failed: ${err?.message ?? err}`);
    return { failed: true };
  }

  const matching = selectNewPosts(posts, [...seen, ...notified], keywords);

  if (seeded) {
    const newest = matching[0];
    if (newest === undefined) {
      log('Lead feed seeded with 0 matching posts.');
    } else {
      log(
        `Lead feed seeded with ${matching.length} matching posts. Newest: ` +
          `${matchKeyword(newest.text, keywords)}  ${preview(newest.text)}  ${oneLine(newest.url)}`,
      );
    }
  } else {
    for (const post of matching) {
      try {
        await notifier({ checkedAt: now(), keyword: matchKeyword(post.text, keywords), post });
      } catch (err) {
        log(`lead notification failed: ${err?.message ?? err}`);
        return { failed: true };
      }
      notified.add(post.id);
    }
  }

  try {
    await writeJsonAtomic(statePath, {
      seen: capSeen(
        [...posts.map((post) => post.id), ...seen],
        posts.map((post) => post.id),
      ),
    });
  } catch (err) {
    log(`Lead state save failed: ${err?.message ?? err}`);
    return { failed: true };
  }
  notified.clear();
  return { failed: false };
}
