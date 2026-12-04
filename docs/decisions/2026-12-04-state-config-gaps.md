# Decision log: 2026-12-04 state and config gaps

Base `306dfb6`. Each finding has a repro in `test/repro/` that fails on the base
and passes at the head of this branch. The PR evidence comment holds the raw
before and after output for every repro.

## F1 Corrupt search state fails loudly

- Cause: `loadState` caught the JSON or shape error, logged a reseed line, and
  returned empty state, so `runSearchFeed` seeded the current matches and
  overwrote the file. A product that appeared during the gap was swallowed.
- Choice: throw from `loadState` before any write. `ENOENT` stays a silent seed.
- Rejected: reseed with a warning, which is the bug; moving the file aside
  automatically, which hides the failure and invents a backup policy.
- Evidence: `f1` repro goes from exit 0, reseed log, file overwritten to exit 1,
  a line naming the path and saying fix or delete, and a byte-identical file.

## F2 Broken searches config does not stop the products

- Cause: `main()` awaited `loadSearches` before the daemon and the watch banner,
  so a parse or shape error exited 1 before any product check.
- Choice: catch the error into a local `searchFeed` descriptor, start the daemon
  and poller anyway, log the broken file, and let `--once` exit 1 after the
  product checks. Long-running mode keeps watching products.
- Rejected: relying on launchd to restart into the same broken file; retrying the
  load every search interval, which adds a second load path.
- Evidence: `f2` repro goes from empty stdout and exit 1 to the watch banner,
  the product seed, a broken-feed log naming the path, and exit 1.

## F3 Missing searches file names the path

- Cause: `loadSearches` returned `[]` for `ENOENT`, and `main()` logged the same
  `Search feed: no entries.` line as an existing empty array.
- Choice: an `access` check that treats only `ENOENT` as missing, a distinct log
  line naming the path and saying to create it with an array of entries, and
  exit 0. An empty array keeps the no-entries line.
- Rejected: changing `loadSearches`' return shape; logging from inside the
  loader.
- Evidence: `f3` repro goes from `Search feed: no entries.` to
  `Search feed: <path> is missing. Create it with a JSON array of entries to
  enable the feed.`

## F4 Save before notify

- Cause: the notifier ran inside the watch loop and `writeJsonAtomic` ran after
  it. A save throw killed the process with the old observation on disk, so the
  next run re-sent the same text.
- Choice: the persisted observation is the commit point. Build `nextWatches`,
  save atomically, commit memory only on success, then deliver the cycle's
  transition alerts. A failed save logs, suppresses the alerts, and retries next
  cycle, so the first successful save delivers each transition exactly once.
- Rejected: notify then save with an in-memory retry, which duplicates after a
  process death; a durable pending-alert outbox, whose clearing save can fail
  after the alert leaves and duplicate it.
- Accepted window: a successful save followed by a process death before the
  notifier runs loses that alert, never duplicates it.
- Evidence: `f4` repro goes from two LIVE lines across two runs to one, with run
  1 exiting 1 on `state save failed` and printing no LIVE.

## F5 Salvage valid watch entries

- Cause: `isStateFile` ended with `every(isObservationState)`, so one bad entry
  made the whole file look like an older layout and every watch was reseeded.
- Choice: validate entries one at a time, keep the valid ones, log the bad id,
  and save the cleaned file through the F4 path. An all-valid file is not
  rewritten.
- Rejected: failing the whole file loudly like search state, which turns one bad
  cache entry into an outage for every watch; dropping the bad entry in memory
  only, which re-logs on every start and never converges.
- Evidence: `f5` repro goes from the good watch logging `No state ... Seeding`
  to no reseed, a `dropped the entry for bad` line, the good `checkedAt`
  preserved, and no `bad` key in the saved file.

## F6 One search notification per generation

- Cause: the dedupe set was rebuilt from `previous.matches` only, so a URL that
  left the match list was forgotten and its return looked new.
- Choice: the record owns `seen`, the URLs already known under its saved
  `keywords` and `maxPrice`. Seed and config changes set it to the current
  matches and notify nobody; a normal run notifies an unseen URL and adds it.
  Old records derive it from `matches`.
- Rejected: a separate per-generation map, which duplicates the record's
  ownership; a generation counter, which is a second source of truth.
- Evidence: `f6` repro goes from a second UPC `found` line on re-entry to none,
  while a maxPrice or keyword change still resets the generation.

## F7 POKE_HEADLESS reaches the daemon

- Cause: `main()` called `startDaemon` without `daemonArgs`, so the daemon never
  saw `--headed`; `signin.mjs` already proved the flag works.
- Choice: `daemonArgs: config.headless ? [] : ['--headed']` at the poller call.
- Rejected: a new `headless` option on `startDaemon`; changing the Python argv
  parser.
- Evidence: `f7` repro goes from an argv without `--headed` to one carrying it
  when `POKE_HEADLESS=0`, with the `=1` control unchanged.

## F8 Hold docs match the wire

- Cause: the protocol examples used `watch` and `watchId`; the client sends
  `holdId` and `url`, and `fetcher/daemon.py` dispatches on those keys.
- Choice: docs follow the client and daemon. A fixture captures the real request
  and a source check pins the daemon keys, so the docs cannot drift again.
- Rejected: changing the client or daemon to the documented keys, which would
  break the working hold path.
- Evidence: `f8` repro goes from seven docs violations to none, with captured
  `hold:start` `{holdId, url}`, `hold:poll` `{holdId}`, and `hold:stop`
  `{holdId}`.

## Adversarial follow-ups (2026-12-04)

The independent verifier re-ran every repro on the base and the head and probed
the edge cases. It found four issues in this branch and two pre-existing ones.

Fixed in this branch:

- The repro README documented `node --test test/repro/`, which the Node runner
  treats as a module path. The working command is the quoted glob
  `node --test 'test/repro/*.test.mjs'`.
- A watch id of `__proto__` lost its entry in the per-entry state rewrite:
  `watches[id] = entry` set the map's prototype instead of adding an own entry.
  State maps now have a null prototype. Covered in `test/poll.test.mjs`.
- A `seen` list that omitted a URL present in `matches` re-notified that URL.
  The dedupe set now unions `seen` with `matches`. Covered in
  `test/search.test.mjs`.
- A config change plus a zero-card render saved an empty generation, so the
  product re-announced when it returned. A zero-card render now never writes,
  even when the config changed. Covered in `test/search.test.mjs`.
- The F2 repro inherited `POKE_SEARCHES_ENABLED` from the shell. It now sets it
  explicitly, so the repro is reproducible from any shell.

Fixed in the D4 follow-up (2026-12-04):

- The search feed notified before it saved, so a failed search-state save
  duplicated a `found` alert across processes. The record is now saved before
  the alert: a failed save logs, keeps the previous record, and retries next
  interval; a notification failure after a successful save is logged and not
  retried, so the alert is lost rather than duplicated.
  `test/repro/d4-search-save-order.test.mjs` covers the cross-process case.
