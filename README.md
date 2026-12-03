# pokemon-card-watcher

Poll a watch list of product pages and show a macOS notification when a first-party seller has an MSRP offer at or below that entry's price ceiling. Marketplace sellers never notify. A second feed reads @PokemonRestocks through a Nitter mirror and notifies when a post mentions Target or Walmart. The default watch list covers two 30th Celebration Ultra-Premium Collection products, one at Best Buy and one at Pokemon Center, each capped at $179.99.

## What it covers

`products.json` at the repo root holds the watch list. Each entry names a product page, the seller that counts as first-party, and an optional price ceiling. Every check reads the Product JSON-LD block on the page and keeps every offer in it. It selects the first offer whose seller matches the entry's seller, ignoring case, and whose price is at or below the entry's ceiling. Only that offer can produce a notification.

Marketplace offers never notify. An entry with no offer from its named seller at or below its ceiling — a marketplace-only page, or a first-party price above the ceiling — reports `no MSRP offer` and stays quiet until a qualifying offer appears.

Best Buy blocks plain HTTP clients, so checks run a real headless browser through CloakBrowser. The fetcher opens one page, reads the HTML, prints one JSON line, and closes the browser in a finally block.

### Lead feed

Target and Walmart product pages have no Product JSON-LD, so the poller cannot watch them as product entries. The lead feed reads the public timeline of @PokemonRestocks through the Nitter mirror at `POKE_LEADS_URL`. A post that mentions a configured keyword, `target` or `walmart` by default, produces a notification. The feed runs on its own interval, 600 seconds by default, after the product entries in the same cycle.

The mirror is a third-party service. It can be slow, block a request, or go down. A lead failure logs and leaves the lead state untouched, and product checks keep running. The feed seeds silently on its first run, so starting the poller does not replay old posts.

## Requirements

- Node 22.9 or newer.
- CloakBrowser installed with uv. The default interpreter is `~/.local/share/uv/tools/cloakbrowser/bin/python`. Set `CLOAKBROWSER_PYTHON` if yours lives elsewhere.
- Network access to the Nitter mirror. The default is `https://nitter.tiekoetter.is/PokemonRestocks`.
- macOS for notifications. On other systems the poller prints the same line and skips the notification.

## Run it

1. Copy the environment example.

   ```sh
   cp .env.example .env
   ```

   The defaults poll the two entries in `products.json` every 300 seconds and the lead feed every 600 seconds. Edit `products.json` to change the watch list and `.env` to change either cadence or a state path.

2. Run one check to seed the state file.

   ```sh
   npm run once
   ```

   The first check of each URL writes its state record and sends no notification. Later checks compare against it. State is keyed by URL, so a new entry seeds silently and a removed entry's old record is ignored. The first run also seeds the lead feed. It records the post ids already on the timeline and sends no lead notifications. If every product check fails, `npm run once` exits nonzero.

3. Start the poller.

   ```sh
   npm run poll
   ```

   Leave it running. Press Ctrl+C to stop. The poller checks the product entries every `POKE_INTERVAL_SEC` seconds and the lead feed every `POKE_LEADS_INTERVAL_SEC` seconds.

A change prints one line and shows a macOS notification:

```
2026-12-03 14:02:11  30th UPC Day Or Night (Best Buy)  Pokemon TCG: 30th Celebration Ultra-Premium Collection Day or Night  $49.99 -> $44.99  InStock  https://www.bestbuy.com/product/...
```

When an entry has no first-party offer:

```
2026-12-03 14:07:11  30th UPC Day (Pokemon Center)  Pokemon TCG: 30th Celebration Ultra-Premium Collection Day or Night  no MSRP offer  unknown  https://www.pokemoncenter.com/product/10-10448-121
```

The line shows the entry label, the product name, the previous and current price when both checks had an MSRP offer and the price changed, the availability, and the URL. Otherwise it shows the current price. `unknown` stands for a missing price or availability.

Availability does not affect qualification. A first-party offer at or below the ceiling counts even while it is out of stock, so a restock shows up as an availability change (`OutOfStock` to `InStock`).

A new matching lead prints its own line and shows a notification titled `Pokemon drop lead`:

```
2026-12-03 14:12:03  lead  target  Target restocked the 30th Celebration Ultra-Premium Collection  https://nitter.tiekoetter.is/PokemonRestocks/status/...
```

The lead line shows the check time, the word `lead`, the matched keyword, the first 160 characters of the post text, and the post URL.

## Text messages

Set `POKE_IMESSAGE_TO` to a phone number such as `+15551234567` or an Apple ID email. The poller then texts you when a watched first-party offer transitions into `InStock`. Nothing else texts. Leads never text. A price change while the offer is already `InStock` does not text. A move to `OutOfStock` does not text. The first check of a URL seeds it without a text.

The channel is off until `POKE_IMESSAGE_TO` is set. Sends run through the macOS Messages app with `osascript`, so macOS may ask for Automation permission on the first send. A failed send logs `iMessage send failed: <message>` and is not retried.

## The watch list

`products.json` holds an array of entries. The poller validates it at startup and exits with an error naming the bad entry.

| Field | Type | Meaning |
|---|---|---|
| `label` | string | Name shown in logs and notifications. Must be non-empty. |
| `url` | string | Product page. Must be an `http` or `https` URL. Must be unique. |
| `seller` | string | Seller name that counts as first-party. Case-insensitive. Must be non-empty. |
| `maxPrice` | number or null | Highest MSRP price to accept. Omitted or null accepts any price. Must be a positive finite number when set. |

Duplicate URLs are an error.

## One browser seat

CloakBrowser provides one browser seat. Each check starts a browser and closes it before the next check. The poller runs product entries and the lead feed one at a time in one process. Run one poller at a time. A second poller, or another CloakBrowser job, contends for the same seat.

## How it works

Node owns configuration, the watch list, state, scheduling, selection, diffing, and notifications. Python owns the browser. On each cycle Node checks every entry in order. For each entry it runs `fetcher/fetch_product.py` with the entry's URL and parses the JSON line into a snapshot with every offer. It selects the first offer from the entry's seller that passes the entry's price ceiling, then compares that offer's price and availability with the previous check for the same URL. The state file holds one record per URL: label, product name, URL, check time, and the selected offer, or null when none qualified. A save writes a temporary file and renames it into place after every successful entry check.

After the product entries, Node runs the lead check when its own interval has elapsed. The check runs `fetcher/fetch_leads.py` with the Nitter URL, drops posts whose id is already in the lead state, and drops posts that match no keyword. It notifies the rest newest first and saves the most recent 500 post ids. The lead state lives in its own file, and a lead failure leaves it untouched. The last lead attempt is kept in memory, so a restart checks the lead feed on its first cycle.

The first check of a URL seeds its record without notifying, even when no offer qualified. A failed fetch for one entry logs the error, backs that entry off, and leaves its state untouched; the other entries are still checked. Backoff starts at 30 seconds and doubles to 5 minutes, then resets after a successful check.

## Configuration

Every setting has a default, so a missing or empty `.env` works. The full list is in [docs/reference.md](docs/reference.md).

| Variable | Default | Meaning |
|---|---|---|
| `POKE_WATCHLIST_PATH` | `products.json` | Watch list file. |
| `POKE_INTERVAL_SEC` | `300` | Seconds between checks, 60 to 3600. |
| `POKE_MAC_NOTIFY` | on for macOS | Set to `0` to skip notifications. |
| `POKE_IMESSAGE_TO` | empty (off) | Phone number or Apple ID email. Texts when a first-party offer transitions to `InStock`. |
| `POKE_STATE_PATH` | `.state/products.json` | Product state file. |
| `CLOAKBROWSER_PYTHON` | uv tool path | Python interpreter with CloakBrowser. |
| `POKE_FETCHER_PATH` | `fetcher/fetch_product.py` | Product fetcher script. |
| `POKE_FETCH_TIMEOUT_SEC` | `120` | Kill a fetch after this many seconds, 10 to 300. |
| `POKE_LEADS_URL` | `https://nitter.tiekoetter.is/PokemonRestocks` | Nitter timeline to read. |
| `POKE_LEADS_FETCHER_PATH` | `fetcher/fetch_leads.py` | Lead fetcher script. |
| `POKE_LEADS_KEYWORDS` | `target,walmart` | Comma-separated keywords, matched ignoring case. |
| `POKE_LEADS_INTERVAL_SEC` | `600` | Seconds between lead checks, 60 to 3600. |
| `POKE_LEADS_ENABLED` | on | Set to `0` to skip the lead feed. |
| `POKE_LEADS_STATE_PATH` | `.state/leads.json` | Lead state file. |

## Tests

```sh
npm test
```

The tests inject the product fetcher and the lead fetcher, so they never open a browser.
