# Repro tests

Each file is one finding's repro. The tests run against the browser-free `stub-daemon.py` (or an inline fake daemon), with temp state paths. They use no network, no CloakBrowser, and no live retailer.

| File | Finding | Fails on 306dfb6 | Passes at head |
|---|---|---|---|
| `f1-corrupt-search-state.test.mjs` | corrupt search state | exit 0, reseed, overwritten | exit 1, names path, untouched |
| `f2-broken-searches-config.test.mjs` | broken searches.json | dies before product checks | products run, exit 1 |
| `f3-missing-searches-file.test.mjs` | missing searches.json | "no entries" only | names path and how to enable |
| `f4-state-save-failure.test.mjs` | save failure duplicate | 2 LIVE across two runs | 1 LIVE, run 1 exits 1 |
| `f5-corrupt-watch-entry.test.mjs` | one bad watch entry | good watch reseeded | good kept, bad dropped |
| `f6-search-reentry.test.mjs` | search re-entry | UPC found again | silent; config resets |
| `f7-headless-config.test.mjs` | POKE_HEADLESS | no `--headed` | `--headed` when 0 |
| `f8-hold-protocol-docs.test.mjs` | hold docs | docs use watch/watchId | docs use holdId/url |
| `d4-search-save-order.test.mjs` | search save ordering | 2 found across the failed run and retry | 1 found; the failed run sends none |

Run one repro:

```
node --test test/repro/f1-corrupt-search-state.test.mjs
```

Run all of them:

```
node --test 'test/repro/*.test.mjs'
```
