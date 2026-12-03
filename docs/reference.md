# Reference

## Watch entry

`products.json` holds an array of watch entries. The poller loads and validates it at startup.

| Field | Type | Meaning |
|---|---|---|
| `label` | string | Name shown in logs and notifications. Must be non-empty after trimming. |
| `url` | string | Product page. Must parse as an `http` or `https` URL. Must be unique in the file. |
| `seller` | string | Seller name that counts as first-party. Matched case-insensitively. Must be non-empty after trimming. |
| `maxPrice` | number or null | Highest price to accept. Omitted or null accepts any price. Must be a positive finite number when set. |

Validation errors name the file and the entry index. A duplicate URL names the URL instead. A missing file, invalid JSON, a non-array, an empty array, a duplicate URL, and any invalid field stop the poller before the first check.

## Snapshot

A snapshot is what the fetcher returns and Node validates.

| Field | Type | Meaning |
|---|---|---|
| `name` | string | Product name from the Product JSON-LD block. |
| `url` | string | Product page URL. |
| `checkedAt` | ISO 8601 string | When the check ran. |
| `offers` | Offer[] | Every offer in the Product JSON-LD block. |

## Offer

| Field | Type | Meaning |
|---|---|---|
| `sku` | string or null | Offer SKU from the JSON-LD offer. |
| `price` | number or null | Price in USD. Null when the offer has no price. |
| `availability` | string or null | Raw `availability` value, usually a schema.org URL such as `https://schema.org/InStock`. |
| `seller` | string or null | `seller.name` when `seller` is an object. Null otherwise. |

## Qualifying offer

For each entry, the qualifying offer is the first offer whose `seller` equals that entry's `seller` ignoring case. When the entry's `maxPrice` is set, the offer must also have a finite `price` at or below that ceiling. An offer with a null price never qualifies when a ceiling is set.

Best Buy's own offers use the seller name `Best Buy`. Marketplace offers use the seller's name, such as `WeTheHobby` or `BlueProton`. Pokemon Center's first-party seller name is `Pokémon Center`. A marketplace offer never qualifies for either entry, so it never produces a notification.

## Lead post

The lead fetcher returns posts from the Nitter timeline. Node validates every field when the JSON line crosses the process boundary.

| Field | Type | Meaning |
|---|---|---|
| `id` | string | Numeric status id from the post link. |
| `at` | string | Post time from the link title, such as `Dec 3, 2026 · 10:15 AM UTC`. |
| `text` | string | Post text from `.tweet-content`. |
| `url` | string | Post URL, resolved against the Nitter URL. |

## Product state file

`POKE_STATE_PATH` holds one state object as JSON. `products` is keyed by the entry URL:

```json
{
  "products": {
    "https://www.bestbuy.com/product/pokemon-trading-card-game-30th-celebration-ultra-premium-collection-day-or-night-1-ultra-premium-collection-per-order-styles-may-vary/JJG2TL8254": {
      "label": "30th UPC Day Or Night (Best Buy)",
      "name": "Pokemon TCG: 30th Celebration Ultra-Premium Collection Day or Night",
      "url": "https://www.bestbuy.com/product/pokemon-trading-card-game-30th-celebration-ultra-premium-collection-day-or-night-1-ultra-premium-collection-per-order-styles-may-vary/JJG2TL8254",
      "seller": "Best Buy",
      "maxPrice": 179.99,
      "checkedAt": "2026-12-03T21:09:42.511Z",
      "offer": {
        "sku": "6606082",
        "price": 49.99,
        "availability": "https://schema.org/InStock",
        "seller": "Best Buy"
      }
    },
    "https://www.pokemoncenter.com/product/10-10448-121": {
      "label": "30th UPC Day (Pokemon Center)",
      "name": "Pokemon TCG: 30th Celebration Ultra-Premium Collection Day",
      "url": "https://www.pokemoncenter.com/product/10-10448-121",
      "seller": "Pokémon Center",
      "maxPrice": 179.99,
      "checkedAt": "2026-12-03T21:09:43.024Z",
      "offer": null
    }
  }
}
```

`offer` is the qualifying offer at the last successful check of that URL, or null when none qualified. A state record's `url` must equal its key. `seller` and `maxPrice` record the entry config used for that check; a record from an older state file without them is still read.

The poller creates the file on the first successful check and rewrites it after every successful entry check. A save writes `<state>.<pid>.<uuid>.tmp` and renames it into place, so a crash leaves either the old file or the new one. A failed fetch leaves that entry's record untouched.

The first check of a URL seeds its record and sends no notification. A record for a URL that is no longer in the watch list is ignored and left in place.

## Lead state file

`POKE_LEADS_STATE_PATH` holds the lead state as JSON:

```json
{
  "seen": [
    "1990000000000000002",
    "1990000000000000001"
  ]
}
```

`seen` holds the most recent post ids, newest first, capped at 500. The feed saves it after every successful fetch. A save writes `<state>.<pid>.<uuid>.tmp` and renames it into place. A fetch failure leaves the file untouched. A missing or invalid state file seeds the feed silently from the current timeline, so no old post notifies. A valid state file with an empty `seen` list is not a seed: every matching post in it notifies.

## Change detection

Each URL is compared with its own previous record.

| Previous offer | Next offer | Notification |
|---|---|---|
| absent | any | None. The record is seeded. |
| null | present | The MSRP offer appeared. |
| present | null | The MSRP offer is gone. |
| present | present, price or availability changed | The offer changed. |
| present | present, price and availability unchanged | None. |
| null | null | None. |

A change to the label, name, SKU, seller, URL, or check time does not notify. A change to the entry's `seller` or `maxPrice` re-seeds the record silently instead of notifying. A marketplace offer never reaches a notification.

The iMessage channel texts only when the next offer is `InStock` and the previous offer is not. In the table above, the null to present and `OutOfStock` to `InStock` rows text. The present to null, `InStock` to `OutOfStock`, and price-change-while-`InStock` rows do not. A seed never texts. A lead never texts.

## Lead notification

Each new matching post prints one line and, on macOS, shows a notification titled `Pokemon drop lead`.

```
2026-12-03 14:12:03  lead  target  Target restocked the 30th UPC  https://nitter.tiekoetter.is/PokemonRestocks/status/1990000000000000002#m
```

The line holds the local check time, `lead`, the matched keyword, the first 160 characters of the post text, and the post URL. A post that matches more than one keyword uses the first keyword in `POKE_LEADS_KEYWORDS` order. The first run seeds without notifying and logs the matching count and the newest matching post.

## Text notification

`POKE_IMESSAGE_TO` enables texts through the macOS Messages app. A text fires only when a check moves a first-party offer into `InStock` and the previous check's offer was not `InStock`.

```
LIVE 30th UPC Day Or Night (Best Buy)  $49.99  https://www.bestbuy.com/product/...
```

The text holds `LIVE`, the entry label, the price, and the URL. A null price reads `price unknown`. macOS may ask for Automation permission to control Messages on the first send. A failed send logs `iMessage send failed: <message>` and is not retried. The channel is off until `POKE_IMESSAGE_TO` is set.

## Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `POKE_WATCHLIST_PATH` | `products.json` | Watch list file. |
| `POKE_INTERVAL_SEC` | `300` | Seconds between product checks. Integer 60 to 3600. |
| `POKE_MAC_NOTIFY` | `1` on macOS, `0` elsewhere | `0` skips the notification and still prints the line. |
| `POKE_IMESSAGE_TO` | empty | Phone number such as `+15551234567` or an Apple ID email. Empty disables text messages. |
| `POKE_STATE_PATH` | `.state/products.json` | Product state file. |
| `POKE_FETCHER_PATH` | `fetcher/fetch_product.py` | Product fetcher script. |
| `CLOAKBROWSER_PYTHON` | `~/.local/share/uv/tools/cloakbrowser/bin/python` | Interpreter with CloakBrowser installed. |
| `POKE_FETCH_TIMEOUT_SEC` | `120` | Kill a fetch after this many seconds. Integer 10 to 300. |
| `POKE_LEADS_URL` | `https://nitter.tiekoetter.is/PokemonRestocks` | Nitter timeline to read. |
| `POKE_LEADS_FETCHER_PATH` | `fetcher/fetch_leads.py` | Lead fetcher script. |
| `POKE_LEADS_KEYWORDS` | `target,walmart` | Comma-separated keywords. Matched against the post text ignoring case. Must hold at least one keyword. |
| `POKE_LEADS_INTERVAL_SEC` | `600` | Seconds between lead checks. Integer 60 to 3600. |
| `POKE_LEADS_ENABLED` | `1` | `0` skips the lead feed. |
| `POKE_LEADS_STATE_PATH` | `.state/leads.json` | Lead state file. |

## Product fetcher contract

`fetcher/fetch_product.py` takes the product URL as its only argument. It prints exactly one JSON line to stdout and exits 0 on success.

```json
{"ok":true,"name":"Pokemon TCG: 30th Celebration Ultra-Premium Collection Day or Night","offers":[{"sku":"6606082","price":49.99,"availability":"https://schema.org/InStock","seller":"Best Buy"}]}
```

Every offer carries `sku`, `price`, `availability`, and `seller`. `seller` comes from `offers[].seller.name` when `seller` is an object, else null. `sku` accepts a string or an integer, which becomes a string. `price` accepts a finite number or a numeric string, which becomes a number; a non-finite value becomes null. Any other missing or wrong-type field becomes null.

On any failure it prints `{"ok":false,"error":"..."}` and exits 1. Node treats a nonzero exit, an unparseable stdout, or a payload that fails validation as a fetch failure.

The fetcher launches CloakBrowser headless, loads the page with a 45 second navigation timeout, reads the HTML, finds the Product JSON-LD block, reads every offer, and closes the browser in a finally block.

## Lead fetcher contract

`fetcher/fetch_leads.py` takes the Nitter URL as its only argument. It prints exactly one JSON line to stdout and exits 0 on success.

```json
{"ok":true,"posts":[{"id":"1990000000000000002","at":"Dec 3, 2026 · 10:15 AM UTC","text":"Target restock online","url":"https://nitter.tiekoetter.is/PokemonRestocks/status/1990000000000000002#m"}]}
```

It launches CloakBrowser headless, loads the timeline with `domcontentloaded`, and polls `.timeline-item` every 500 milliseconds for up to 30 seconds. It tolerates navigation errors while the bot check clears. It reads up to 30 posts, using `.tweet-content` for the text and `.tweet-date a` for the link and title. Posts without a status link are skipped. The browser closes in a finally block.

On any failure it prints `{"ok":false,"error":"..."}` and exits 1. Node treats a nonzero exit, an unparseable stdout, or a payload that fails validation as a lead fetch failure.

## Failure behavior

A fetch failure for one entry logs the error, leaves that entry's record untouched, and sends no notification. That entry backs off while the other entries continue on the normal cycle. Backoff starts at 30 seconds and doubles to 5 minutes, then resets after a successful check. The entry is retried on the first cycle at or after its backoff deadline. On the last cycle of a run, the failure line omits the retry note.

A lead fetch failure logs the error and leaves the lead state untouched. Product checks continue, and the next lead attempt waits for the lead interval. A lead state save failure logs and does not stop the poller. Already-notified ids are also held in memory, so a failed save does not re-notify the same posts on the next interval. A failing product entry does not stop the lead check.

A product state save failure stops the poller with an error naming the file. If a notification throws, the poller logs the error, leaves that entry's record for the next cycle to retry, and keeps checking the other entries.

## Scripts

| Command | What it does |
|---|---|
| `npm run poll` | Check every entry every `POKE_INTERVAL_SEC` seconds and the lead feed every `POKE_LEADS_INTERVAL_SEC` seconds. |
| `npm run once` | Run one cycle of product checks and one lead check. Exits 1 when every product check failed. |
| `npm test` | Run the tests. No browser is opened. |

## Limits

- Product pages and lead posts only. The product fetcher reads one top-level `Product` JSON-LD block per page; a block nested under `@graph` is not read. The lead feed reads the @PokemonRestocks timeline through a third-party Nitter mirror.
- Target and Walmart are covered as leads, not product pages. Their product pages have no Product JSON-LD.
- The Nitter mirror can change its markup or go down. A change to `.timeline-item`, `.tweet-content`, or `.tweet-date a` breaks the lead fetcher until the selectors are updated.
- The lead state keeps 500 ids. A post that leaves the timeline and returns after its id is dropped can notify again.
- First-party offers only. Marketplace sellers are ignored per entry.
- Best Buy's first-party seller string is assumed to be `Best Buy`. It has not been observed live because the watched listing has shown no first-party offer since the watch started. If a restock produces no notification, check the `seller` values in the fetcher output and update the entry.
- One seller and one price ceiling per entry.
- Online listing only. No store stock, shipping, or purchase limits.
- CloakBrowser provides one browser seat. Run one poller at a time.
- An offer with no seller name cannot qualify.
