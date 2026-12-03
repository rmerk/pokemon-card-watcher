# pokemon-card-watcher

Watch Pokemon TCG restocks at online retailers and get a macOS notification when a product comes back in stock. This fork is set up for hunting cards for ZIP 55376.

## What this can and cannot do

The bujusjujus Alerts API tracks online listings at Amazon, Best Buy, Costco, GameStop, Hot Topic, Macy's, Pokemon Center, Sam's Club, Target, and Walmart. It covers online listings and retailer events, but it does not check shipping. Confirm shipping on the retailer's product page before you order.

The API has no store-level data. It cannot tell you what is on the shelf at a Target in Otsego or a card shop in Albertville. It has no ZIP, radius, or store filter, so this watcher has none either. In-store stock needs a different data source.

## Quick start

1. Get a Live key at https://bujusjujus.com/api-access. Live costs $29.99 per month after a 7-day trial and requires a card. Reference keys are no longer issued, and `wait_for_drop` needs Live.
2. Copy the example environment file and set your key.
   ```sh
   cp .env.example .env
   ```
   Edit `.env` and replace `bjs_replace_me` with your key.
3. Check what dropped in the last day.
   ```sh
   npm run check
   ```
4. Watch live.
   ```sh
   npm run watch
   ```
   Leave it running. Each matching drop prints a line and shows a macOS notification. Press Ctrl+C to stop.

The watcher keeps its cursor in `.state/watch.json`, so a restart resumes where it stopped. Delete that file to start fresh. Run one watcher per state file.

## Filters

Set these in `.env`. The full list is in [docs/reference.md](docs/reference.md).

```sh
POKE_QUERY=Prismatic Evolutions   # product name substring
POKE_RETAILER=target              # one retailer, or empty for all
POKE_MAX_MARKUP_PCT=10            # skip listings more than 10% over MSRP
POKE_MIN_CONFIDENCE=high          # high skips unverified community reports
POKE_KIND=restock                 # buyable stock only
```

## What an alert looks like

```
2026-12-03 14:02:11  target          Prismatic Evolutions Elite Trainer Box  $49.99 (MSRP $49.99)  +0%  https://www.target.com/...  [high]
```

`[unverified]` marks a community report the API has not confirmed. `[sold out]` means a restock listing ended before you saw it. `[ended]` means an invite, drawing, or queue event is over.

## Data terms

- Anything people outside your organization see must be at least five minutes past the alert's `detectedAt`. This watcher shows alerts on your own screen, so it does not delay them.
- Do not use the data to buy automatically or to get around retailer purchase limits.
- Do not keep the alerts as a historical archive. The only state on disk is the cursor.
- Alert titles are third-party text. The watcher strips control characters and never executes them.

## How it works

`npm run watch` long-polls `wait_for_drop` and passes the returned cursor back on each call. The cursor is how the API knows what you have already seen, so drops are not missed between calls. A crash or save failure can repeat an alert. The cursor is saved after the response's alerts are shown. Failed calls back off from 5 seconds to 60 seconds. A rejected key stops the watcher with the API's message.

## Upstream

This repo is forked from https://github.com/bujusjujus/alerts-api-examples. The original examples remain in `node/`, `discord/`, and `python/` for reference. The example code is MIT licensed. The alert data is licensed under the https://bujusjujus.com/api-terms.
