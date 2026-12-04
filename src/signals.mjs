// Low-traffic drop signals that tell you to check by hand.
//
// Every request here is a plain HTTPS fetch with an honest User-Agent, on a
// fixed schedule with a per-kind floor. There is no browser, proxy, rotating
// identity, or randomized timing. The first block or challenge from a source
// stops every check against that source's site until you clear it yourself.

import { readFile } from 'node:fs/promises';
import { writeJsonAtomic } from './state-file.mjs';
import { oneLine } from './text.mjs';

export const USER_AGENT = 'pokemon-card-watcher/0.2 (personal, low-frequency restock alerts)';

// The shortest gap allowed between two checks of one source, in seconds.
export const MIN_INTERVAL_SEC = {
  feed: 600,
  discord: 300,
  queue: 1800,
  bestbuy: 300,
};

const STATE_VERSION = 1;
const MAX_SEEN = 300;
const ROBOTS_TTL_MS = 24 * 60 * 60 * 1000;

const DEFAULT_QUEUE_MARKERS = [
  'queue-it',
  'you are now in line',
  'you are in line',
  'virtual queue',
  'waiting room',
];

// Text that bot protection serves instead of the page. Any of these, or a
// 401, 403, or 429, counts as a block.
const BLOCK_MARKERS = [
  /captcha-delivery\.com/i,
  /\bdatadome\b/i,
  /px-captcha|perimeterx/i,
  /_Incapsula_Resource/i,
  /challenges\.cloudflare\.com|cf-chl-/i,
  /<title>\s*Access Denied\s*<\/title>/i,
];
const BLOCK_STATUSES = new Set([401, 403, 429]);

// --- config -----------------------------------------------------------------

function fail(index, message) {
  throw new Error(`signals[${index}] ${message}`);
}

function requireString(entry, index, field) {
  const value = entry[field];
  if (typeof value !== 'string' || value.trim() === '') fail(index, `needs a non-empty string ${field}`);
  return value.trim();
}

function requireHttps(entry, index, field) {
  const value = requireString(entry, index, field);
  let url;
  try {
    url = new URL(value);
  } catch {
    fail(index, `${field} is not a URL: ${value}`);
  }
  if (url.protocol !== 'https:') fail(index, `${field} must be https: ${value}`);
  return url.href;
}

function readKeywords(entry, index) {
  if (entry.keywords === undefined) return [];
  if (!Array.isArray(entry.keywords) || !entry.keywords.every((k) => typeof k === 'string')) {
    fail(index, 'keywords must be a list of strings');
  }
  return entry.keywords.map((k) => k.trim().toLowerCase()).filter((k) => k !== '');
}

function parseSource(entry, index) {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) fail(index, 'is not an object');
  const id = requireString(entry, index, 'id');
  const kind = requireString(entry, index, 'kind');
  const floor = MIN_INTERVAL_SEC[kind];
  if (floor === undefined) fail(index, `has unknown kind "${kind}"`);

  const interval = entry.minIntervalSec ?? floor;
  if (!Number.isInteger(interval) || interval < floor) {
    fail(index, `minIntervalSec must be an integer of at least ${floor} for kind ${kind} (got ${interval})`);
  }
  if (entry.enabled !== undefined && typeof entry.enabled !== 'boolean') fail(index, 'enabled must be true or false');

  const source = {
    id,
    kind,
    label: typeof entry.label === 'string' && entry.label.trim() !== '' ? entry.label.trim() : id,
    enabled: entry.enabled ?? true,
    minIntervalSec: interval,
  };

  if (kind === 'feed') {
    source.url = requireHttps(entry, index, 'url');
    source.keywords = readKeywords(entry, index);
    source.site = new URL(source.url).hostname;
  } else if (kind === 'discord') {
    source.channelId = requireString(entry, index, 'channelId');
    if (!/^\d+$/.test(source.channelId)) fail(index, 'channelId must be a numeric Discord id');
    if (entry.guildId !== undefined) {
      source.guildId = requireString(entry, index, 'guildId');
      if (!/^\d+$/.test(source.guildId)) fail(index, 'guildId must be a numeric Discord id');
    }
    source.keywords = readKeywords(entry, index);
    source.site = 'discord.com';
  } else if (kind === 'queue') {
    source.url = requireHttps(entry, index, 'url');
    source.retailer = requireString(entry, index, 'retailer');
    source.markers = entry.markers === undefined ? DEFAULT_QUEUE_MARKERS : readKeywords({ keywords: entry.markers }, index);
    source.site = new URL(source.url).hostname;
  } else if (kind === 'bestbuy') {
    source.sku = requireString(entry, index, 'sku');
    if (!/^\d+$/.test(source.sku)) fail(index, 'sku must be numeric');
    if (typeof entry.maxPrice !== 'number' || !(entry.maxPrice > 0)) fail(index, 'needs a positive maxPrice');
    source.maxPrice = entry.maxPrice;
    source.site = 'api.bestbuy.com';
  }
  return source;
}

export function parseSignals(value) {
  if (!Array.isArray(value)) throw new Error('signals file must hold a list');
  const sources = value.map(parseSource);
  const ids = new Set();
  for (const source of sources) {
    if (ids.has(source.id)) throw new Error(`signals file repeats id "${source.id}"`);
    ids.add(source.id);
  }
  return sources;
}

export async function loadSignals(path) {
  return parseSignals(JSON.parse(await readFile(path, 'utf8')));
}

// --- parsing ----------------------------------------------------------------

function decodeEntities(text) {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&');
}

function tag(block, name) {
  const match = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
  return match ? oneLine(decodeEntities(match[1])) : '';
}

function atomLink(block) {
  const links = [...block.matchAll(/<link\b([^>]*)\/?>/gi)].map((m) => m[1]);
  const preferred = links.find((attrs) => !/rel=/.test(attrs) || /rel=["']alternate["']/.test(attrs));
  const href = preferred?.match(/href=["']([^"']+)["']/);
  return href ? decodeEntities(href[1]) : '';
}

// Read RSS 2.0 items or Atom entries into { id, title, url }.
export function parseFeed(xml) {
  const items = [...xml.matchAll(/<item\b[\s\S]*?<\/item>/gi)].map((m) => m[0]);
  if (items.length > 0) {
    return items.map((block) => {
      const url = tag(block, 'link');
      const title = tag(block, 'title').replace(/^"(.*)"$/, '$1');
      return { id: tag(block, 'guid') || url || title, title, url };
    });
  }
  const entries = [...xml.matchAll(/<entry\b[\s\S]*?<\/entry>/gi)].map((m) => m[0]);
  if (entries.length > 0 || /<feed\b/i.test(xml) || /<rss\b/i.test(xml)) {
    return entries.map((block) => {
      const url = atomLink(block);
      const title = tag(block, 'title');
      return { id: tag(block, 'id') || url || title, title, url };
    });
  }
  throw new Error('response is not an RSS or Atom feed');
}

export function isBlocked({ status, body = '' }) {
  if (BLOCK_STATUSES.has(status)) return `http ${status}`;
  const marker = BLOCK_MARKERS.find((re) => re.test(body));
  return marker ? `challenge page (${marker.source})` : null;
}

// A queue is open when the page sends you to a waiting room or shows one.
export function detectQueue({ status, location, body = '' }, markers = DEFAULT_QUEUE_MARKERS) {
  if (location) {
    let host = '';
    try {
      host = new URL(location).hostname;
    } catch {
      host = '';
    }
    if (/(^|\.)queue-it\.net$/i.test(host)) return { open: true, evidence: `redirect to ${host}` };
    const hay = location.toLowerCase();
    const hit = markers.find((m) => hay.includes(m.replace(/\s+/g, '-')) || hay.includes(m.replace(/\s+/g, '')));
    if (hit) return { open: true, evidence: `redirect to ${oneLine(location)}` };
  }
  const text = body.toLowerCase();
  const hit = markers.find((m) => text.includes(m));
  if (hit) return { open: true, evidence: `page shows "${hit}"` };
  return { open: false, evidence: `http ${status}, no waiting room` };
}

// Best Buy Products API answer for one sku. Only a Best Buy-sold, online
// orderable offer at or under the ceiling counts.
export function readBestBuy(product, maxPrice) {
  if (product === null || typeof product !== 'object') throw new Error('Best Buy API returned no product');
  const price = typeof product.salePrice === 'number' ? product.salePrice : null;
  const online = product.onlineAvailability === true;
  const orderable = product.orderable === 'Available';
  const marketplace = product.marketplace === true;
  const buyable = online && orderable && !marketplace && price !== null && price > 0 && price <= maxPrice;
  const evidence = `onlineAvailability=${product.onlineAvailability} orderable=${product.orderable}` +
    (marketplace ? ' marketplace=true' : '');
  return { buyable, price, evidence, url: typeof product.url === 'string' ? product.url : null, name: product.name ?? null };
}

// --- robots.txt -------------------------------------------------------------

// Rules for "User-agent: *" only. Longest match wins; Allow wins a tie.
export function parseRobots(text) {
  const rules = [];
  let applies = false;
  let inAgents = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const match = line.match(/^([a-z-]+)\s*:\s*(.*)$/i);
    if (!match) continue;
    const field = match[1].toLowerCase();
    const value = match[2].trim();
    if (field === 'user-agent') {
      if (!inAgents) applies = false;
      inAgents = true;
      if (value === '*') applies = true;
      continue;
    }
    inAgents = false;
    if (!applies) continue;
    if ((field === 'allow' || field === 'disallow') && value !== '') {
      rules.push({ allow: field === 'allow', path: value });
    }
  }
  return rules;
}

function ruleMatches(rulePath, path) {
  const anchored = rulePath.endsWith('$');
  const pattern = (anchored ? rulePath.slice(0, -1) : rulePath)
    .split('*')
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${pattern}${anchored ? '$' : ''}`).test(path);
}

export function robotsAllows(rules, path) {
  let best = null;
  for (const rule of rules) {
    if (!ruleMatches(rule.path, path)) continue;
    if (best === null || rule.path.length > best.path.length || (rule.path.length === best.path.length && rule.allow)) {
      best = rule;
    }
  }
  return best === null || best.allow;
}

// --- state ------------------------------------------------------------------

function emptyState() {
  return { version: STATE_VERSION, sources: {}, stopped: {} };
}

export async function loadSignalState(path, log = console.log) {
  let text;
  try {
    text = await readFile(path, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return emptyState();
    throw err;
  }
  try {
    const value = JSON.parse(text);
    if (value?.version === STATE_VERSION && value.sources && value.stopped) return value;
  } catch {
    // fall through to reseed
  }
  log(`Signal state ${path} is unreadable. Starting fresh, which re-seeds every feed silently.`);
  return emptyState();
}

export function saveSignalState(path, state) {
  return writeJsonAtomic(path, state);
}

// --- checks -----------------------------------------------------------------

async function get(fetchImpl, url, { headers = {}, redirect = 'follow' } = {}) {
  const res = await fetchImpl(url, {
    headers: { 'user-agent': USER_AGENT, ...headers },
    redirect,
    signal: AbortSignal.timeout(30_000),
  });
  const body = await res.text();
  return { status: res.status, location: res.headers.get('location'), body };
}

function matching(text, keywords) {
  if (keywords.length === 0) return '';
  const hay = text.toLowerCase();
  return keywords.find((k) => hay.includes(k)) ?? null;
}

function capSeen(ids) {
  return [...new Set(ids)].slice(0, MAX_SEEN);
}

async function checkFeed(source, record, ctx) {
  const res = await get(ctx.fetch, source.url);
  const blocked = isBlocked(res);
  if (blocked) return { blocked };
  if (res.status !== 200) throw new Error(`http ${res.status}`);
  const items = parseFeed(res.body);
  const seeded = !Array.isArray(record.seen);
  const seen = new Set(record.seen ?? []);
  const alerts = [];
  if (!seeded) {
    for (const item of items) {
      if (seen.has(item.id)) continue;
      const keyword = matching(item.title, source.keywords);
      if (keyword === null) continue;
      alerts.push({ kind: 'lead', source, title: item.title, url: item.url, detail: keyword });
    }
  }
  record.seen = capSeen([...items.map((i) => i.id), ...(record.seen ?? [])]);
  if (seeded) ctx.log(`${source.id}: seeded with ${items.length} items, no alerts`);
  return { alerts };
}

async function checkDiscord(source, record, ctx) {
  if (!ctx.discordToken) return { skipped: 'DISCORD_BOT_TOKEN is not set' };
  const url = `https://discord.com/api/v10/channels/${source.channelId}/messages?limit=25`;
  const res = await get(ctx.fetch, url, { headers: { authorization: `Bot ${ctx.discordToken}` } });
  const blocked = isBlocked(res);
  if (blocked) return { blocked: `${blocked} from Discord (check the bot token and channel access)` };
  if (res.status !== 200) throw new Error(`http ${res.status}`);
  const messages = JSON.parse(res.body);
  if (!Array.isArray(messages)) throw new Error('Discord returned no message list');
  const seeded = !Array.isArray(record.seen);
  const seen = new Set(record.seen ?? []);
  const alerts = [];
  if (!seeded) {
    for (const message of [...messages].reverse()) {
      if (seen.has(message.id)) continue;
      const text = [message.content ?? '', ...(message.embeds ?? []).map((e) => `${e.title ?? ''} ${e.description ?? ''}`)].join(' ');
      const keyword = matching(text, source.keywords);
      if (keyword === null) continue;
      const link = source.guildId
        ? `https://discord.com/channels/${source.guildId}/${source.channelId}/${message.id}`
        : (message.embeds ?? []).find((e) => e.url)?.url ?? '';
      alerts.push({ kind: 'lead', source, title: oneLine(text).slice(0, 160), url: link, detail: keyword });
    }
  }
  record.seen = capSeen([...messages.map((m) => m.id), ...(record.seen ?? [])]);
  if (seeded) ctx.log(`${source.id}: seeded with ${messages.length} messages, no alerts`);
  return { alerts };
}

async function robotsFor(origin, ctx) {
  const cached = ctx.robots.get(origin);
  if (cached && ctx.now() - cached.at < ROBOTS_TTL_MS) return cached;
  const res = await get(ctx.fetch, `${origin}/robots.txt`);
  const blocked = isBlocked(res);
  const entry = { at: ctx.now(), blocked, rules: res.status === 200 && !blocked ? parseRobots(res.body) : [] };
  ctx.robots.set(origin, entry);
  return entry;
}

async function checkQueue(source, record, ctx) {
  const url = new URL(source.url);
  const robots = await robotsFor(url.origin, ctx);
  if (robots.blocked) return { blocked: `${robots.blocked} on robots.txt` };
  if (!robotsAllows(robots.rules, url.pathname + url.search)) {
    return { skipped: `robots.txt disallows ${url.pathname}` };
  }
  const res = await get(ctx.fetch, source.url, { redirect: 'manual' });
  const blocked = isBlocked(res);
  if (blocked) return { blocked };
  const { open, evidence } = detectQueue(res, source.markers);
  const wasOpen = record.open === true;
  record.open = open;
  record.evidence = evidence;
  if (open && !wasOpen) {
    return { alerts: [{ kind: 'queue', source, title: `${source.retailer} waiting room is open`, url: source.url, detail: evidence }] };
  }
  if (!open && wasOpen) ctx.log(`${source.id}: waiting room closed (${evidence})`);
  return { alerts: [] };
}

async function checkBestBuy(source, record, ctx) {
  if (!ctx.bestBuyKey) return { skipped: 'BESTBUY_API_KEY is not set' };
  const fields = 'sku,name,url,salePrice,onlineAvailability,orderable,marketplace';
  const url = `https://api.bestbuy.com/v1/products/${source.sku}.json?show=${fields}&apiKey=${encodeURIComponent(ctx.bestBuyKey)}`;
  const res = await get(ctx.fetch, url);
  const blocked = isBlocked(res);
  if (blocked) return { blocked: `${blocked} from the Best Buy API (bad key or over the call limit)` };
  if (res.status !== 200) throw new Error(`http ${res.status}`);
  const read = readBestBuy(JSON.parse(res.body), source.maxPrice);
  const was = record.buyable === true;
  Object.assign(record, { buyable: read.buyable, price: read.price, evidence: read.evidence });
  if (read.buyable && !was) {
    const price = read.price === null ? '' : ` $${read.price}`;
    return {
      alerts: [{
        kind: 'stock',
        source,
        title: `${source.label} is buyable online${price}`,
        url: read.url ?? `https://www.bestbuy.com/site/${source.sku}.p?skuId=${source.sku}`,
        detail: read.evidence,
      }],
    };
  }
  return { alerts: [] };
}

const CHECKS = { feed: checkFeed, discord: checkDiscord, queue: checkQueue, bestbuy: checkBestBuy };

export function isDue(source, record, nowMs) {
  const last = record?.lastCheckedAt ? Date.parse(record.lastCheckedAt) : -Infinity;
  return nowMs - last >= source.minIntervalSec * 1000;
}

// One pass over every source that is enabled, due, and not stopped. Returns
// the number of sources that failed. The caller saves `state` afterwards.
export async function runSignalsOnce({
  sources,
  state,
  notify,
  fetch: fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  log = console.log,
  robots = new Map(),
  discordToken = '',
  bestBuyKey = '',
}) {
  const ctx = { fetch: fetchImpl, now, log, robots, discordToken, bestBuyKey };
  let failed = 0;
  for (const source of sources) {
    if (!source.enabled) continue;
    if (state.stopped[source.site]) continue;
    const record = (state.sources[source.id] ??= {});
    if (!isDue(source, record, now())) continue;

    let result;
    try {
      result = await CHECKS[source.kind](source, record, ctx);
    } catch (err) {
      failed += 1;
      record.lastCheckedAt = new Date(now()).toISOString();
      log(`${source.id}: check failed: ${err?.message ?? err}`);
      continue;
    }
    // A skip waits a full interval too, so the log does not repeat every tick.
    record.lastCheckedAt = new Date(now()).toISOString();
    if (result.skipped) {
      log(`${source.id}: skipped: ${result.skipped}`);
      continue;
    }

    if (result.blocked) {
      const stop = { at: new Date(now()).toISOString(), sourceId: source.id, reason: result.blocked };
      state.stopped[source.site] = stop;
      log(`${source.id}: ${source.site} answered with ${result.blocked}. Stopped every check against it.`);
      await notify({
        kind: 'blocked',
        source,
        title: `Stopped checking ${source.site}`,
        url: source.url ?? '',
        detail: `${result.blocked}. Run "npm run signals -- --clear ${source.site}" once you want to try again.`,
      });
      continue;
    }
    for (const alert of result.alerts) await notify(alert);
  }
  return { failed };
}
