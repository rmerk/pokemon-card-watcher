# Signals: hear about a drop without hammering the store

`npm run signals` is a separate, low-traffic watcher. It tells you when to go
check by hand. It does not use the browser daemon, and it never buys.

```sh
npm run signals:once     # one pass over every due source
npm run signals          # keep running, one pass a minute; each source keeps its own interval
npm run signals:status   # every source, its last check, and any stopped site
npm run signals -- --clear www.pokemoncenter.com   # resume a site after a block
```

## Rules it keeps

- Every request is a plain HTTPS fetch that names itself:
  `pokemon-card-watcher/0.2 (personal, low-frequency restock alerts)`.
- No proxies, IP rotation, browser fingerprint changes, captcha solving, or
  randomized timing. Each source runs on a fixed interval with a floor that the
  config cannot go under:

  | Kind | Floor | What it reads |
  | --- | --- | --- |
  | `feed` | 10 min | An RSS or Atom feed from a restock newsletter or account |
  | `discord` | 5 min | A channel in your own Discord server, through your own bot |
  | `queue` | 30 min | One retailer page, to see if it sends you to a waiting room |
  | `bestbuy` | 5 min | Best Buy's official Products API, with your API key |

- The first 401, 403, 429, or bot challenge page from a site stops every
  source on that site, saves the stop to `.state/signals.json`, and sends one
  alert. It stays stopped across restarts until you clear it.
- A `queue` source reads the site's `robots.txt` first and skips any page it
  disallows.
- Intervals persist in the state file, so restarting does not trigger an early
  check.

## The sources it ships with

`signals.json` holds the list. Each entry has an `id`, a `kind`, and an
optional `label`, `enabled`, and `minIntervalSec`.

- **TCG Drop Radar** (`feed`, on, every 15 min). A newsletter whose titles
  announce Pokémon Center queues, Walmart and Target drawings, and Best Buy
  invites as they happen. It seeds silently on the first read, then alerts on
  each new post whose title has a keyword such as `queue`, `drawing`, or
  `invite`. This is the main way the watcher learns about a Pokémon Center
  queue without touching Pokémon Center.
- **Your Discord** (`discord`, off). See below.
- **Pokémon Center waiting room** (`queue`, off, every 30 min). Pokémon
  Center's DataDome blocked the home IP on 2026-12-04, so this stays off. Turn
  it on only after the block lifts. One 403 stops it again.
- **Best Buy API** (`bestbuy`, on once you add a key, every 15 min). The ETB,
  the Day or Night UPC, the ex Tin, and the Binder Collection. It alerts when
  the API says the item is orderable online, not marketplace, and at or under
  your ceiling.

## Why each retailer is or is not watched directly

| Retailer | Direct check here | Why |
| --- | --- | --- |
| Best Buy | Yes, through the official API | Best Buy publishes a Products API for this. |
| Pokémon Center | Waiting-room check only, off for now | It blocks automated traffic, and it blocked the home IP. Feeds cover its queues. |
| Walmart, Target | No | Drops are drawings now. Feeds announce the window; you enter by hand. |
| Costco, GameStop, Amazon | No | No public stock API for personal use. Feeds and the retailers' own alerts cover them. |

To add a check for one of these later, add a source only if the retailer
offers an API or the page is allowed by its `robots.txt` and terms.

## Set up a Best Buy API key

1. Make a free account at developer.bestbuy.com and copy your key.
2. Add `BESTBUY_API_KEY=...` to `.env`.
3. Run `npm run signals:once` and check the log for each `bb-api-*` source.

The API answers an invalid key or an exceeded limit with a 403, which stops
the Best Buy sources until you clear `api.bestbuy.com`.

## Set up the Discord source

Many restock servers post to announcement channels that you can follow into a
server of your own. A bot in your own server can then read that channel.

1. Make a server for yourself and a text channel such as `#restocks`.
2. In each restock server you trust, open its announcement channel and choose
   **Follow**, then pick your channel.
3. At discord.com/developers, make an application and a bot. Under **Bot**,
   turn on **Message Content Intent** and copy the token.
4. Invite the bot to your own server with the **Read Message History** and
   **View Channels** permissions.
5. Turn on Developer Mode in Discord settings, right-click your server and
   your channel, and copy their ids into the `restock-discord` entry as
   `guildId` and `channelId`. Set `"enabled": true`.
6. Add `DISCORD_BOT_TOKEN=...` to `.env`.

Leave `keywords` empty to alert on every new message, or list words to match.

## Add another feed

Any RSS or Atom URL works:

```json
{
  "id": "my-feed",
  "kind": "feed",
  "label": "Some restock blog",
  "url": "https://example.com/feed.xml",
  "keywords": ["pokemon center", "queue", "drawing"],
  "minIntervalSec": 900
}
```

Check the site's `robots.txt` allows the feed URL before you add it.
