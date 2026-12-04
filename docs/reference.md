# Reference

## Watch entry

`products.json` holds an array of watch entries. The poller loads and validates it at startup.

| Field | Type | Meaning |
|---|---|---|
| `id` | string | Stable key for state and logs. Must be non-empty and unique in the file. |
| `label` | string | Name shown in logs and notifications. Must be non-empty after trimming. |
| `retailer` | string | How to read the page. One of `bestbuy`, `costco`, or `pokemoncenter`. |
| `url` | string | Product page. Must parse as an `http` or `https` URL. |
| `seller` | string | Seller name that counts as first-party. Matched case-insensitively. Must be non-empty after trimming. |
| `maxPrice` | number or null | Highest price to accept. Omitted or null accepts any price. Must be a positive finite number when set. |
| `sku` | string | Best Buy: required, the SKU the buy-box check addresses. Costco: optional, selects the Product JSON-LD block whose `sku` matches. |
| `offerId` | string or null | Pokemon Center only, optional. The opaque offer id. Discovered from the page when absent. |
| `zipCode` | string or null | Best Buy only, optional. Five digits. Defaults to `POKE_ZIP_CODE`. |
| `minIntervalSec` | number or null | Optional per-entry override of the retailer's minimum spacing. |

Validation errors name the file and the entry index. A duplicate id names the id. A missing file, invalid JSON, a non-array, an empty array, a duplicate id, and any invalid field stop the poller before the first check.

## Search entry

`searches.json` holds an array of search entries. The poller loads and validates it at startup.

- A missing file is an empty feed. Startup names the missing path and says to create it with a JSON array of entries to enable the feed.
- Invalid JSON, a non-array, a duplicate URL, or any invalid field disables the search feed for that run. Startup logs an actionable error naming the file, the product watches keep running, and `--once` exits nonzero.

| Field | Type | Meaning |
|---|---|---|
| `label` | string | Name shown in logs and notifications. Must be non-empty after trimming. |
| `url` | string | Search page. Must parse as an `http` or `https` URL. Must be unique in the file. |
| `keywords` | string[] | Non-empty list of non-empty strings. A product matches only when every keyword is a substring of its title, ignoring case. |
| `maxPrice` | number or null | Highest price to accept. Omitted or null accepts any price. Must be a positive finite number when set. |

Validation errors name the file and the entry index. A duplicate URL names the URL instead.

## Search product

The daemon returns the product cards it found on the page. Node validates every field when the reply crosses the process boundary.

| Field | Type | Meaning |
|---|---|---|
| `title` | string | Product title from the card link, or the card text before `Online Price` when the link has no text. |
| `price` | number or null | First price on the card, normalized to a finite number. Null when the card has no price. |
| `url` | string | Product page URL from the card link. |

The daemon dedupes cards by product URL and skips cards with no URL.

## Observation

An observation is what the daemon returns and Node validates.

| Field | Type | Meaning |
|---|---|---|
| `id` | string | Must equal the watch id. |
| `availability` | string | One of the values below. |
| `price` | number or null | Price of the first-party offer from the page's Product JSON-LD. Null when no first-party offer is present. |
| `name` | string or null | Product name from the Product JSON-LD. |
| `display` | string or null | The retailer's own label for the state, such as `In-Store Only`. |
| `evidence` | string or null | The exact signal that produced the state, such as `buttonState=ADD_TO_CART`. |
| `checkedAt` | ISO 8601 string | When the check ran. |
| `latencyMs` | number or null | How long the daemon spent on the check. |
| `cached` | boolean | True when the daemon answered from its rate-limit cache. |

### Availability

| Value | Meaning |
|---|---|
| `IN_STOCK` | The retailer offers online checkout right now. |
| `IN_STORE_ONLY` | Purchasable in a store, not online. |
| `QUEUED` | In a waiting room, not yet admitted. |
| `OUT_OF_STOCK` | The page loaded and nothing is buyable. |
| `UNAVAILABLE` | Delisted, discontinued, or not yet released. |
| `CHALLENGE` | An anti-bot interstitial answered instead of the page. |
| `UNKNOWN` | The page loaded but carried no signal the adapter recognizes. |
| `ERROR` | The check failed. |

`CHALLENGE`, `ERROR`, and `UNKNOWN` are blind states. A blind state is not evidence that the item is out of stock.

## Buyability

An observation is buyable when all three hold: `availability` is `IN_STOCK`, `price` is a positive number, and that price is at or below `maxPrice` when a ceiling is set. A zero or negative price is a placeholder, not an offer.

The price requirement is load-bearing. Best Buy's marketplace-only pages show an active `Add to Cart` and report `IN_STOCK` from the buy-box check, but their Product JSON-LD carries no Best Buy offer, so `price` is null and the observation is not buyable. Dropping the price requirement would make the watcher alert on, and later buy, a reseller listing at two to eight times MSRP.

## Retailer adapters

### Best Buy

The adapter keeps a warm page on the product URL and calls the buy-box gateway from inside it:

```
GET /gateway/graphql/fulfillment?variables={"fulfillmentOptionsInput":{"buttonState":{"context":"PDP","destinationZipCode":"55423"},"sku":"6685559"}}
```

`buttonStates[0].buttonState` maps to availability: `ADD_TO_CART` and `PRE_ORDER` to `IN_STOCK`, `IN_STORE_ONLY` to `IN_STORE_ONLY`, `SOLD_OUT` and `NOT_AVAILABLE` to `OUT_OF_STOCK`, `COMING_SOON`, `UNAVAILABLE`, and `DISCONTINUED` to `UNAVAILABLE`, anything else to `UNKNOWN`.

The gateway is the authority, not the JSON-LD. The Elite Trainer Box reports `https://schema.org/InStock` in its JSON-LD while the buy box says `In-Store Only`, so a JSON-LD-only watcher reports stock that cannot be bought online.

### Costco

The adapter reads the `Product` JSON-LD blocks on the product page and picks the block for the watch: the one whose `sku` matches the watch `sku` when the watch names one, the only block when the page carries one, and no block when several carry no match. Costco publishes its own offer with a price and an availability URL and no seller, so an offer with no seller counts as first-party; a named seller must equal the watch `seller`, ignoring case. The offer must also be new (`itemCondition` absent, or its last path segment `NewCondition`, ignoring case) and positively priced. The adapter prefers the first qualifying offer whose availability is `InStock`, otherwise the first qualifying offer, so a marketplace or used offer ahead of Costco's own cannot hide it. A page with no qualifying offer reports `UNKNOWN` and no price.

`offers.availability` maps to availability: `InStock` and `PreOrder` to `IN_STOCK`, `OutOfStock`, `BackOrder`, and `SoldOut` to `OUT_OF_STOCK`, `Discontinued` to `UNAVAILABLE`, anything else to `UNKNOWN`. The price is the offer's `price`, normalized from a number or a currency string. The page is checked every 60 seconds; a challenge is reported as `CHALLENGE` and backs off like the other adapters. A page under 2,000 bytes that names `KPSDK` or `ips.js` is Costco's 429 challenge stub and reports `CHALLENGE` before the generic page check runs.

The 30th Celebration 2-pack Day & Night bundle (`4201063569`) is watched this way with `sku` `2007501`, which picks its block when the page carries more than one Product. It carries a one-unit-per-membership limit and does not appear in Costco's search results, so the search feed cannot cover it.

### Pokemon Center

The adapter reads the offer availability endpoint from inside the product page:

```
GET /tpci-ecommweb-api/product/status/<offerId>
```

`_availability[0].state` maps to availability: `AVAILABLE` and `PRE_ORDER` to `IN_STOCK`, `NOT_AVAILABLE` and `SOLD_OUT` to `OUT_OF_STOCK`, `COMING_SOON` and `DISCONTINUED` to `UNAVAILABLE`, anything else to `UNKNOWN`.

Pokemon Center answers the status endpoint with a DataDome challenge under repeated calls. On 2026-12-04 it returned a captcha redirect for the status call while serving the product page normally, with `$179.99 UNAVAILABLE` rendered next to the product name. The adapter therefore falls back to the page: it reloads once and reads the label a customer sees, mapping `Add to Cart` and `Add to Bag` to `IN_STOCK`, `Sold Out` and `Out of Stock` to `OUT_OF_STOCK`, and `Unavailable` and `Coming Soon` to `UNAVAILABLE`. The evidence string says which signal answered.

The label match is ordered, because "unavailable" contains "available" and a dead listing must never read as in stock. A page load is heavier than the API call, so the watch asks for one every 120 seconds.

## Change detection

Each watch is compared with its own previous observation.

| Transition | Notification | Text |
|---|---|---|
| No previous observation | None. The record is seeded. | None |
| Not buyable to buyable | `LIVE` | Yes |
| Buyable to not buyable | `gone`, unless the next state is blind | No |
| Availability changed, neither side blind, next buyable | `changed` | No |
| Price changed, next buyable | `changed` | No |
| Either side blind, or next not buyable | None. The blind streak handles blindness. | No |

A change alerts only when the next observation is buyable. A marketplace offer (`IN_STOCK`, no first-party price), an offer above the ceiling, and an in-store-only state therefore stay quiet even when the availability string changes. A challenge after a live offer does not report `gone`. When sight returns and the offer is buyable again, a second `LIVE` fires; that repeat is a deliberate safety choice, because a missed restock costs more than a duplicate.

A watch that stays blind for `POKE_BLIND_ALERT_AFTER` consecutive checks alerts once as `unreadable`, then stays quiet until it can read the page again.

## Holding a queue

`npm run hold -- <watch id>` opens the watch page once and reads it on a short interval without navigating, because a reload forfeits a waiting-room place. The daemon returns raw page signals and Node classifies them.

| Hold state | Meaning |
|---|---|
| `QUEUED` | A waiting room is showing a position. |
| `ADMITTED` | The queue page is gone and the product page is showing. |
| `CHALLENGE` | A DataDome challenge is showing. |
| `UNAVAILABLE` | The page says the item is gone. |
| `UNKNOWN` | None of the above. |

`npm run prove:hold` drives the hold against a local fixture waiting room that admits itself after six seconds. It asserts the run is `QUEUED` then `ADMITTED`, and that the fixture served exactly one page request, so any reload fails the proof. The fixture also proves the classifier does not confuse a short product page with a challenge stub.

## Checkout

An order runs only from an intent file. `parseIntent` refuses a wrong authorization phrase, an unknown watch, a quantity outside one to five, a `maxTotal` below the watch ceiling times the quantity, a window in the past, and a non-boolean `completeWithoutMe`.

The driver returns one status:

| Status | Meaning |
|---|---|
| `REFUSED` | No first-party offer, or its price is above the watch ceiling. |
| `NOT_BUYABLE` | The fresh observation is not `IN_STOCK`. |
| `STOPPED_CEILING` | A total exceeded `maxTotal`. Nothing was ordered. |
| `STOPPED_DEVIATION` | The page did not do what the step needed. The detail names it. |
| `AT_PAYMENT` | The cart is correct and the intent does not allow completing. |
| `NEEDS_LOGIN` | Checkout wants a sign-in and offered no guest path. Nothing was ordered. |
| `NEEDS_DETAILS` | The checkout form is missing contact details or a payment method. Nothing was ordered. |
| `COMPLETED` | A confirmation was seen after Place Order. |

Best Buy's identity page offers **Continue as Guest**, and the guest checkout is a three-step wizard (contact, pickup, payment) whose payment step needs a card. The driver never types a card, so a guest session is a diagnostic, not a purchase path: it reports what the page asks for and stops with `NEEDS_DETAILS`. The purchase path is a stored login, where the account supplies the contact and payment details.

Place Order is never clicked without a selected payment method, and running out of Continue steps is a shortfall, not a green light. After Place Order the driver waits up to 45 seconds for a confirmation in the page text or URL, because a real confirmation can arrive later than a fixed short wait and reporting a failure after the order was placed is a false negative. The fixture delays its confirmation five seconds to prove that wait.

`npm run prove` runs the whole driver against a local fixture storefront: observe, add to cart, cart check, checkout, Place Order, confirmation. It proves the last step without a card or a real order, and `npm run prove:guard` runs the same store with an incomplete checkout and asserts `NEEDS_DETAILS` and no order. The fixture adapter refuses any host but localhost.

Two checks guard the cart. The add-to-cart click waits for the page to load and for the header badge to change, because the buy box is inert before the bundle hydrates and the cart page renders whatever the add request has committed. An empty cart has no badge at all, so absence counts as zero; the badge appears about 1.5 seconds after a committed add. The cart must then hold exactly one line whose line total is the offer price times the authorized quantity. A cart with another item stops the order instead of deleting it, and a doubled quantity stops it instead of buying two.

The click helper dispatches at most one click. A click that throws may still have landed, and on an add-to-cart or Place Order button a second click buys twice.

## State files

The product state file holds one observation per watch id:

```json
{
  "version": 2,
  "watches": {
    "pc-upc-day": {
      "id": "pc-upc-day",
      "label": "30th UPC Day (Pokemon Center)",
      "availability": "OUT_OF_STOCK",
      "price": 179.99,
      "evidence": "_availability.state=NOT_AVAILABLE",
      "checkedAt": "2026-12-04T11:58:50Z"
    }
  }
}
```

A state file from an older layout is reseeded. A file that is not JSON is a hard error.

- One invalid watch entry is dropped and logged by id. The valid entries keep their saved observations, and the cleaned file is saved. A file with only valid entries is not rewritten.
- The file is written when an observation changed or when a bad entry was dropped, so a steady state does not rewrite it every tick.
- A failed save logs `state save failed`, keeps the previous state in memory, and retries on the next tick. A transition alert is delivered only after its observation is saved. A failed save therefore produces no alert, and the next successful save delivers the transition exactly once.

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

`seen` holds the most recent post ids, newest first, plus every id still on the fetched timeline, so the list can exceed 500. The feed saves it after every successful fetch. A save writes `<state>.<pid>.<uuid>.tmp` and renames it into place. A fetch failure leaves the file untouched. A missing or invalid state file seeds the feed silently from the current timeline, so no old post notifies. A valid state file with an empty `seen` list is not a seed: every matching post in it notifies. Keeping a pinned post that is older than the 500 newest is what makes it notify once instead of every run.

## Search state file

`POKE_SEARCHES_STATE_PATH` holds the search state as JSON. `searches` is keyed by the search URL:

```json
{
  "searches": {
    "https://www.costco.com/s?keyword=pokemon+30th+celebration": {
      "label": "Costco 30th Celebration",
      "checkedAt": "2026-12-04T18:02:11.000Z",
      "keywords": ["30th"],
      "maxPrice": 179.99,
      "matches": [
        {
          "title": "Pokemon TCG 30th Celebration Ultra-Premium Collection",
          "price": 179.99,
          "url": "https://www.costco.com/pokemon-tcg-30th-celebration.product.100123.html"
        }
      ],
      "seen": [
        "https://www.costco.com/pokemon-tcg-30th-celebration.product.100123.html"
      ]
    }
  }
}
```

`matches` holds the products that matched at the last successful check, in page order. The record's `keywords` and `maxPrice` are the entry config used for that check. The feed saves the file after each successful check. A save writes `<state>.<pid>.<uuid>.tmp` and renames it into place. A failed fetch leaves that entry's record untouched. A missing file seeds every entry silently. A corrupt file (invalid JSON or the wrong shape) fails the search check loudly, names the path, and is not overwritten; the product watches keep running and `--once` exits nonzero. A zero-card render is never saved: the first one waits for a non-empty render to seed, and a later one keeps the entry's previous matches. The feed saves the record before it notifies: a `found` alert is delivered only after its record is saved. A failed save logs, keeps the previous record, and retries on the next interval, so a later process cannot notify the same URL again. A notification failure after a successful save is logged and not retried, so the alert is lost rather than duplicated. A record for a search URL that is no longer in `searches.json` is ignored and left in place.

`seen` holds every product URL already known under the record's `keywords` and `maxPrice`, including the seed and every URL already notified. A URL that leaves the match list and later re-enters stays silent. A change to `keywords` or `maxPrice` starts a new generation, re-seeds silently, and resets `seen`. Records written before `seen` existed derive it from `matches`.

### Search matches

Each search entry is compared with its own previous record by product URL.

| Previous matches | Next matches | Notification |
|---|---|---|
| entry absent | any | None. The record is seeded. |
| URL absent | URL appears | The product appeared. |
| URL present | URL present | None. |
| URL present | URL absent | None. The match is dropped. |

A change to the entry's `keywords` or `maxPrice` re-seeds the record silently. A price change on the same URL does not notify again while the URL stays in the results.
## Lead notification

Each new matching post prints one line and, on macOS, shows a notification titled `Pokemon drop lead`.

```
2026-12-03 14:12:03  lead  target  Target restocked the 30th UPC  https://nitter.tiekoetter.is/PokemonRestocks/status/1990000000000000002#m
```

The line holds the local check time, `lead`, the matched keyword, the first 160 characters of the post text, and the post URL. A post that matches more than one keyword uses the first keyword in `POKE_LEADS_KEYWORDS` order. The first run seeds without notifying and logs the matching count and the newest matching post.

## Search notification

Each new matching product prints one line and, on macOS, shows a notification titled `Pokemon product found`.

```
2026-12-04 18:02:11  found  Costco 30th Celebration  $179.99  Pokemon TCG 30th Celebration Ultra-Premium Collection  https://www.costco.com/pokemon-tcg-30th-celebration.product.100123.html
```

The line holds the local check time, `found`, the entry label, the price, the product title, and the product URL. A null price reads `price unknown`. The first run of an entry seeds without notifying.

## Text notification

`POKE_IMESSAGE_TO` enables texts through the macOS Messages app. A text fires only when a check makes a first-party offer buyable: in stock, positively priced, and inside the ceiling. A blind check after a live offer does not text, and the next live offer after that gap texts again.

```
LIVE 30th UPC Day Or Night (Best Buy)  $49.99  https://www.bestbuy.com/product/...
```

The text holds `LIVE`, the entry label, the price, and the URL. A null price reads `price unknown`. macOS may ask for Automation permission to control Messages on the first send. A failed send logs `iMessage send failed: <message>` and is not retried. The channel is off until `POKE_IMESSAGE_TO` is set.

With `POKE_IMESSAGE_LEADS=1`, each new drop lead also texts:

```
LEAD target  Target restocked the 30th UPC  https://nitter.tiekoetter.is/PokemonRestocks/status/1990000000000000002#m
```

The lead text holds `LEAD`, the matched keyword, the first 160 characters of the post text, and the post URL. Lead texts are off by default.

Each new search match also texts when `POKE_IMESSAGE_TO` is set:

```
FOUND Costco 30th Celebration  $179.99  Pokemon TCG 30th Celebration Ultra-Premium Collection  https://www.costco.com/pokemon-tcg-30th-celebration.product.100123.html
```

The search text holds `FOUND`, the entry label, the price, the product title, and the product URL. A null price reads `price unknown`.

## Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `POKE_WATCHLIST_PATH` | `products.json` | Watch list file. |
| `POKE_TICK_MS` | `2000` | Milliseconds between checks. Integer 500 to 60000. |
| `POKE_MAC_NOTIFY` | `1` on macOS, `0` elsewhere | `0` skips the notification and still prints the line. |
| `POKE_IMESSAGE_TO` | empty | Phone number or Apple ID email. Empty disables texts. |
| `POKE_IMESSAGE_LEADS` | `0` | `1` also texts each new drop lead. |
| `POKE_STATE_PATH` | `.state/products.json` | Product state file. |
| `POKE_DAEMON_PATH` | `fetcher/daemon.py` | The browser daemon. |
| `CLOAKBROWSER_PYTHON` | `~/.local/share/uv/tools/cloakbrowser/bin/python` | Interpreter with CloakBrowser installed. |
| `POKE_DAEMON_TIMEOUT_SEC` | `90` | Kill one daemon request after this many seconds. Integer 10 to 600. |
| `POKE_HEADLESS` | `1` | `0` opens a visible window, which is how you sign in to a retailer. The poller passes `--headed` to the daemon when the value is `0`, so the window works from the poller and not only from `npm run signin`. |
| `POKE_ZIP_CODE` | `55423` | Delivery zip for Best Buy buy-box checks. Five digits. |
| `POKE_BLIND_ALERT_AFTER` | `5` | Consecutive unreadable checks before one alert. Integer 1 to 1000. |
| `POKE_LEADS_URL` | `https://nitter.tiekoetter.is/PokemonRestocks` | Nitter timeline to read. |
| `POKE_LEADS_KEYWORDS` | `target,walmart` | Comma-separated keywords. Must hold at least one. |
| `POKE_LEADS_INTERVAL_SEC` | `600` | Seconds between lead checks. Integer 60 to 3600. |
| `POKE_LEADS_ENABLED` | `1` | `0` skips the lead feed. |
| `POKE_LEADS_STATE_PATH` | `.state/leads.json` | Lead state file. |
| `POKE_SEARCHES_PATH` | `searches.json` | Search entry file. A missing file is an empty list. |
| `POKE_SEARCHES_INTERVAL_SEC` | `300` | Seconds between search checks. Integer 60 to 3600. |
| `POKE_SEARCHES_ENABLED` | `1` | `0` skips the search feed. |
| `POKE_SEARCHES_STATE_PATH` | `.state/searches.json` | Search state file. |

## Daemon protocol

`fetcher/daemon.py` owns the browser. Node speaks line-delimited JSON on its stdin and reads replies on stdout. Logs go to stderr.

```json
{"id":"r1","op":"observe","watch":{...}}
{"id":"r1","ok":true,"observation":{...}}
{"id":"r2","op":"leads","url":"https://nitter.tiekoetter.is/PokemonRestocks"}
{"id":"r2","ok":true,"posts":[...]}
{"id":"r10","op":"search","url":"https://www.costco.com/s?keyword=pokemon+30th+celebration"}
{"id":"r10","ok":true,"products":[...]}
{"id":"r3","op":"hold:start","holdId":"pc-upc-day","url":"https://www.pokemoncenter.com/product/10-10448-121"}
{"id":"r3","ok":true,"signals":{...}}
{"id":"r4","op":"hold:poll","holdId":"pc-upc-day"}
{"id":"r5","op":"hold:stop","holdId":"pc-upc-day"}
{"id":"r6","op":"checkout","intent":{...},"watch":{...}}
{"id":"r7","op":"ping"}
{"id":"r8","op":"restart"}
{"id":"r9","op":"quit"}
```

`holdId` is the watch id that addresses an open hold.

The daemon answers `observe` from a per-watch cache when the last check is newer than the retailer's minimum spacing, marking the reply `cached: true`. That is what lets Node tick every two seconds while Pokemon Center sees one request every twenty-five.

A dead daemon is respawned on the next request. A request in flight when the daemon dies rejects with the exit status.

## Limits

- **One browser seat.** CloakBrowser allows one session, and a killed session holds its seat for about four minutes. The daemon is the only browser user, and the lead and search feeds run through it. `npm run pause` closes the browser cleanly before it returns, so a hold or a buy can start immediately; a crash costs up to four minutes of blindness.
- **Pokemon Center rate-limits.** Repeated calls produce a DataDome challenge. The status endpoint can be blocked while the page still loads, which is why the page label is the fallback. A challenge doubles the wait, up to sixteen times the base (about 32 minutes at a 120 second base), and one clean read resets it, because retrying at the base interval keeps the block alive. Detection there cannot be faster than the challenge allows; the queue is the mechanism that makes a drop winnable.
- **Best Buy has no first-party 30th UPC listing.** All seven 30th Celebration Ultra-Premium Collection pages are marketplace-only, with resellers from $389 to $1399 against a $179.99 MSRP. The watch entries stay because a first-party listing would appear as a `Best Buy` offer on one of them.
- **Best Buy's first-party seller string** is assumed to be `Best Buy`. It has not been observed on a 30th UPC listing because none has carried a first-party offer.
- **The final click needs a stored login.** The driver stops at a sign-in wall and reports `NEEDS_LOGIN`. Run `npm run signin -- <retailer>` once so the profile holds a session; without it an armed order can never reach Place Order.
- **`buttonState=ADD_TO_CART` is not proof the page can add.** On 2026-12-04 the DJI Osmo Mobile 7P returned `ADD_TO_CART` from the gateway, its page rendered an enabled Add to Cart, and the click added nothing. The cart guard stopped the order with `STOPPED_DEVIATION`, but detection still reports `IN_STOCK` for a listing like that.
- **One seller and one price ceiling per entry.**
- **Online listing only.** No store stock, shipping estimates, or purchase limits.
- **The Nitter mirror** can change its markup or go down. A change to `.timeline-item`, `.tweet-content`, or `.tweet-date a` breaks the lead feed until the selectors are updated.
- **Target and Walmart are leads, not buy paths.** Their product pages have no usable first-party buy box, and their store-level endpoints are barred by their terms.
- **The search feed reads only what the page renders.** A product the search page does not return is invisible to the feed. The Costco card link patterns, the price pattern, and the 7 second render wait are fixed; a markup change breaks the search until they are updated.
- **Costco's 2-pack is a direct product watch.** Its offer lives in Product JSON-LD, not in a per-SKU gateway, and the listing is limited to one unit per membership every seven days. The watch ceiling is $287.99, the price observed on 2026-12-04; a higher restock price does not notify.
- **The search feed compares product URLs.** A product whose URL changes notifies again, and the feed never opens the product page, so it cannot confirm stock or the seller.
