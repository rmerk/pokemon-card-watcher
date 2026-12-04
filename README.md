# pokemon-card-watcher

Watch retailer product pages and tell you the moment a first-party seller will sell you the item at or below your price ceiling. Marketplace sellers never notify.

One long-lived browser holds a warm page per watch and reads each retailer's own availability endpoint, so a check costs a fraction of a second instead of a browser launch. The default watch list covers the 30th Celebration Ultra-Premium Collection at Pokemon Center and four Best Buy listings, plus the Elite Trainer Box.

## What it actually buys you

A check reads the retailer's own buy-box or availability endpoint, not just the page's marketing JSON-LD. That distinction matters:

- **Best Buy's Elite Trainer Box** reports `InStock` in its structured data while the buy box says `In-Store Only`. The watcher reports `IN_STORE_ONLY` and stays quiet.
- **Best Buy's Ultra-Premium Collection pages are marketplace-only.** They show an active `Add to Cart` from resellers at $389 to $1399 against a $179.99 MSRP. The watcher reports `IN_STOCK` with no first-party price and treats that as not buyable, so it never alerts on a scalper.

An item counts as buyable only when the retailer offers online checkout, the offer is first-party, and its price is known and inside the ceiling.

## What it does not do yet

It does not sit in a retailer's waiting room and it does not complete a purchase. Detection is the whole of the current build.

## Requirements

- Node 22.9 or newer.
- CloakBrowser installed with uv. The default interpreter is `~/.local/share/uv/tools/cloakbrowser/bin/python`. Set `CLOAKBROWSER_PYTHON` if yours lives elsewhere.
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

   The first check of each watch seeds its record and sends no notification. If every check fails, `npm run once` exits nonzero.

3. Start the poller.

   ```sh
   npm run poll
   ```

   It checks every watch every `POKE_TICK_MS` milliseconds, two seconds by default. A change prints one line:

```
2026-12-04 11:58:50  LIVE  30th UPC Day (Pokemon Center)  $179.99  IN_STOCK  _availability.state=AVAILABLE  https://www.pokemoncenter.com/product/10-10448-121
```

The line holds the check time, the transition kind, the watch label, the price, the availability, the exact signal that produced it, and the URL.

## Speed, measured

Against the live pages on 2026-12-04, five watches:

- Warm pass, which opens each page once: 6.8 seconds.
- Steady state, all five watches: 346 to 889 milliseconds per pass.
- Per observation: p50 218ms, p95 671ms.

Best Buy answers a buy-box check in about 170ms. Pokemon Center is held to one request every 25 seconds because it answers repeated calls with a DataDome challenge that also blocks navigation.

## How it works

`fetcher/daemon.py` owns one persistent browser profile and keeps a warm page per watch. Node speaks line-delimited JSON to it and receives observations back. The daemon rate-limits each retailer on its own, so a fast tick never hammers a retailer that cannot take it.

Each retailer has an adapter. Best Buy reads `buttonStates[0].buttonState` from its fulfillment gateway. Pokemon Center reads `_availability[0].state` from its offer status endpoint. Both calls run from inside the page so they carry the session's cookies and fingerprint.

The daemon also reads the @PokemonRestocks timeline through a Nitter mirror for drop leads, in the same browser, because CloakBrowser allows one session.

Full detail is in [docs/reference.md](docs/reference.md).

## The watch list

`products.json` holds an array of entries. Each names its `id`, `label`, `retailer`, `url`, `seller`, and `maxPrice`, plus `sku` for Best Buy or `offerId` for Pokemon Center.

## Tests

```sh
npm test
```

The tests inject the observer and the daemon process, so they never open a browser.
