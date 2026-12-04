# pokemon-card-watcher

Watch retailer product pages and tell you the moment a first-party seller will sell you the item at or below your price ceiling. Marketplace sellers never notify.

A second feed reads @PokemonRestocks through a Nitter mirror for drop leads, and a third watches retailer search pages for a matching product that has no product page yet.

One long-lived browser holds a warm page per watch and reads each retailer's own availability endpoint, so a check costs a fraction of a second instead of a browser launch. The default watch list covers the 30th Celebration Ultra-Premium Collection at Pokemon Center, the 2-pack Day & Night bundle at Costco, and four Best Buy listings including the Elite Trainer Box.

## Signals: check-by-hand alerts

`npm run signals` is a separate, low-traffic watcher with no browser. It reads restock newsletters, your own Discord channel, Best Buy's official API, and (when allowed) one retailer waiting-room page every 30 minutes, then tells you to go check by hand. The first block from any site stops every check against it. See [docs/signals.md](docs/signals.md). To turn on each retailer's own alerts, see [docs/retailer-alerts.md](docs/retailer-alerts.md).

## What it actually buys you

A check reads the retailer's own buy-box or availability endpoint, not just the page's marketing JSON-LD. That distinction matters:

- **Best Buy's Elite Trainer Box** reports `InStock` in its structured data while the buy box says `In-Store Only`. The watcher reports `IN_STORE_ONLY` and stays quiet.
- **Best Buy's Ultra-Premium Collection pages are marketplace-only.** They show an active `Add to Cart` from resellers at $389 to $1399 against a $179.99 MSRP. The watcher reports `IN_STOCK` with no first-party price and treats that as not buyable, so it never alerts on a scalper.
- **Costco's 2-pack Day & Night bundle** publishes its offer in Product JSON-LD with a price and an availability URL and no seller, because Costco is the seller. The watcher reloads the page each check, picks the Product block whose `sku` matches the watch, keeps only new Costco offers with a positive price, and prefers one that is in stock: `OUT_OF_STOCK` at $287.99 today. A marketplace or used offer ahead of Costco's own cannot hide it. The listing does not appear in Costco's search results, so it is watched as a product page.

An item counts as buyable only when the retailer offers online checkout, the offer is first-party, and its price is positive and inside the ceiling.

## What it will not do

- It will not solve a CAPTCHA, sign in for you, or answer a 3-D Secure prompt. Any of those stops the run and waits for you.
- It will not type a card number. A guest checkout is a diagnostic that reports what it needs; the purchase path is a stored login.
- It will not empty your cart. If the cart holds another item, the order stops rather than deleting it.
- It will not buy from a marketplace seller, above your ceiling, or more than five units, and it will not work around a purchase limit.

### Search feed

Some products appear on a retailer's search page before they have a product page of their own. `searches.json` holds search pages to watch. Each entry names the page, one or more keywords, and an optional price ceiling. A product matches when every keyword is a substring of its title, ignoring case, and its price is at or below the ceiling. A product with no price never matches when a ceiling is set.

The daemon opens the page in the same browser as the watches and reads every product card it can find. It keys cards by product URL, takes the title from the card link, and takes the first price on the card. A loaded page with no cards returns an empty list, and a zero-card render is never saved: the first one waits for a non-empty render to seed, and a later one keeps the entry's previous matches, so a quiet search is not an error. A page with no title or fewer than 10,000 characters of HTML is a bot challenge, and the check fails. A page that says it could not find a match is a failed check, not an empty result, so the entry keeps its previous matches.

The feed runs on its own interval, 300 seconds by default, after the product entries and before the lead feed. It seeds each search silently on its first non-empty render. Later runs notify each product URL not seen in the current config generation. A URL that drops out and returns stays silent. A change to an entry's `keywords` or `maxPrice` starts a new generation and re-seeds it silently. A found text is sent only after its record is saved; a failed save suppresses that check's alerts and retries, so the same product is not texted twice.

The default `searches.json` watches the Costco search page for `pokemon 30th celebration` and matches titles that contain `30th` at or below $179.99. A $349.97 puzzle and a $179.99 Nintendo gift card that the page returned on 2026-12-03 do not match. The 2-pack Day & Night bundle is watched directly as a product page instead, because Costco's search results do not list it.

## Requirements

- Node 22.9 or newer.
- CloakBrowser installed with uv. The default interpreter is `~/.local/share/uv/tools/cloakbrowser/bin/python`. Set `CLOAKBROWSER_PYTHON` if yours lives elsewhere.
- Network access to the Nitter mirror. The default is `https://nitter.tiekoetter.is/PokemonRestocks`.
- Network access to the retailer search pages in `searches.json`. The default watches Costco.
- macOS for notifications and texts. On other systems the poller prints the same line and skips both.

## Run it

1. Copy the environment example.

   ```sh
   cp .env.example .env
   ```

2. Run one check to seed the state file.

   ```sh
   npm run once
   ```

   The first check of each watch seeds its record and sends no notification. The first run also seeds the lead feed, and each search entry seeds on its first non-empty render, so old posts and products already on the page do not notify. If every product check fails, a configured feed check throws, `searches.json` is broken, or a product-state save fails, `npm run once` exits nonzero. A broken `searches.json` does not stop the product watches.

3. Start the poller.

   ```sh
   npm run poll
   ```

   It checks every watch every `POKE_TICK_MS` milliseconds, two seconds by default. The search feed runs every `POKE_SEARCHES_INTERVAL_SEC` seconds and the lead feed every `POKE_LEADS_INTERVAL_SEC` seconds. A change prints one line and shows a macOS notification:

```
2026-12-04 11:58:50  LIVE  30th UPC Day (Pokemon Center)  $179.99  IN_STOCK  _availability.state=AVAILABLE  https://www.pokemoncenter.com/product/10-10448-121
```

The line holds the check time, the transition kind, the watch label, the price, the availability, the exact signal that produced it, and the URL.

## Speed, measured

Against the live pages on 2026-12-04, five of the six watches:

- Warm pass, which opens each page once: 6.8 seconds.
- Steady state, all five measured watches: 346 to 889 milliseconds per pass.
- Per observation: p50 218ms, p95 671ms.

Best Buy answers a buy-box check in about 170ms. Pokemon Center is held to one request every 120 seconds, and falls back to the availability label on the page when its status endpoint is challenged. The Costco watch answers in about 0.7 seconds.

## Holding a place in a queue

The watcher holds the only CloakBrowser session, so pause it first. `resume` puts it back:

```sh
npm run pause
npm run hold -- pc-upc-day
npm run resume
```

`pause` sends the poller a SIGTERM, which closes the browser before the command returns. A killed session would hold the seat for about four minutes, so this is what makes a hold start immediately.

Pokemon Center puts a drop behind a waiting room, and a reload forfeits the place. The hold command keeps one page open and reads it without navigating.

It prints each position change and returns when the page admits the session. It never reloads and never opens a second session, because CloakBrowser allows one.

`npm run prove:hold` proves that against a local fixture waiting room that admits itself after six seconds. It asserts the states run `QUEUED` to `ADMITTED` and that the fixture served exactly one page request, so a reload would fail the proof.

## Buying an item

Pause the watcher first, for the same reason. An order only runs against a written intent. Create `intents/<name>.json`:

```json
{
  "watchId": "pc-upc-day",
  "quantity": 1,
  "maxTotal": 195,
  "armedUntil": "2026-12-05T00:00:00Z",
  "completeWithoutMe": false,
  "authorization": "I authorize this purchase"
}
```

`npm run buy -- intents/<name>.json` refuses an intent with the wrong authorization phrase, a watch that is not in the list, a quantity outside one to five, a `maxTotal` that cannot cover the watch ceiling, or a window that has passed.

The driver then re-reads the retailer and refuses a marketplace or above-ceiling offer. It adds one unit, reads the cart, and stops unless the cart holds exactly one line at the authorized amount. With `completeWithoutMe: false` it stops at the payment page. With `true` it clicks Checkout and walks the checkout form, then waits for the order confirmation. Place Order is never clicked without a selected payment method.

Best Buy's identity page offers a guest path, but a guest checkout needs a card, and the driver never types one. It reports what the page asks for as `NEEDS_DETAILS` and stops. The purchase path is a stored login, which supplies the contact and payment details.

Every step writes a full-page screenshot to `.state/orders/<watch id>/`.

To keep a retailer login, run `npm run signin -- bestbuy` (or `pokemoncenter`). It opens a headed browser on the same profile and waits while you sign in; the profile keeps the session and nothing is typed for you.

To prove the last step without a card or a real order, `npm run prove` drives the whole checkout against a local fixture storefront and asserts `COMPLETED`; `npm run prove:guard` asserts an incomplete checkout stops with `NEEDS_DETAILS` and places nothing.

## How it works

`fetcher/daemon.py` owns one persistent browser profile and keeps a warm page per watch. Node speaks line-delimited JSON to it and receives observations back. The daemon rate-limits each retailer on its own, so a fast tick never hammers a retailer that cannot take it.

Each retailer has an adapter. Best Buy reads `buttonStates[0].buttonState` from its fulfillment gateway. Pokemon Center reads `_availability[0].state` from its offer status endpoint. Costco reads the price and availability URL from the page's Product JSON-LD. All of them run from inside the page so they carry the session's cookies and fingerprint.

The daemon also reads the @PokemonRestocks timeline through a Nitter mirror for drop leads, and the search pages in `searches.json` for new products, in the same browser, because CloakBrowser allows one session.

Full detail is in [docs/reference.md](docs/reference.md).

## The watch list

`products.json` holds an array of entries. Each names its `id`, `label`, `retailer`, `url`, `seller`, and `maxPrice`, plus `sku` for Best Buy, or for Costco when the page carries more than one Product block, or `offerId` for Pokemon Center. A Costco watch with no `sku` reads the only Product block on the page.

## Texts

Set `POKE_IMESSAGE_TO` to a phone number such as `+15551234567` or an Apple ID email. The poller then texts you when a watched first-party offer becomes buyable: in stock, positively priced, and inside the ceiling. A price change while the offer is already buyable does not text. A move to `OutOfStock` does not text, and neither does a challenge after a live offer. The first check of a URL seeds it without a text.

Set `POKE_IMESSAGE_LEADS=1` to also text each new drop lead. A lead text reads `LEAD <keyword>  <first 160 characters>  <url>`. Lead texts are off by default, even when `POKE_IMESSAGE_TO` is set. The feed remembers the newest 500 post ids plus every id still on the timeline, so a pinned post notifies once rather than every run.

Each new search match also texts, as `FOUND <label>  <price>  <title>  <url>`. A null price reads `price unknown`.

The channel is off until `POKE_IMESSAGE_TO` is set. Sends run through the macOS Messages app with `osascript`, so macOS may ask for Automation permission on the first send. A failed send logs `iMessage send failed: <message>` and is not retried.

## The search list

`searches.json` holds search pages to watch. Each entry names the page, one or more keywords, and an optional price ceiling. A product matches when every keyword is a substring of its title, ignoring case, and its price is at or below the ceiling. A product with no price never matches when a ceiling is set. A missing file is an empty list and startup names the missing path. Invalid JSON or a wrong shape disables the feed for the run without stopping the product watches.

A new match prints one line and shows a notification titled `Pokemon product found`:

```
2026-12-04 18:02:11  found  Costco 30th Celebration  $179.99  Pokemon TCG 30th Celebration Ultra-Premium Collection  https://www.costco.com/pokemon-tcg-30th-celebration.product.100123.html
```

The line shows the check time, the word `found`, the entry label, the price, the product title, and the product URL. A null price reads `price unknown`.
## Tests

```sh
npm test
```

The tests inject the observer and the daemon process, so they never open a browser.
