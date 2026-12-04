#!/usr/bin/env python3
"""Browser-free stand-in for fetcher/daemon.py, driven by environment fixtures.

It speaks the same line-delimited JSON protocol, so `src/poll.mjs --once` runs
its real startup, poll, and exit path without a browser.

Fixtures (all JSON, optional):
  STUB_OBSERVATIONS      object keyed by watch id, each a full observation
  STUB_SEARCH_PRODUCTS   array of {title, price, url}
  STUB_LEADS_POSTS       array of lead posts
  STUB_ARGV_LOG          file to append one JSON argv line per start
"""

import json
import os
import sys


def load(name, fallback):
    raw = os.environ.get(name, "")
    if raw == "":
        return fallback
    return json.loads(raw)


OBSERVATIONS = load("STUB_OBSERVATIONS", {})
SEARCH_PRODUCTS = load("STUB_SEARCH_PRODUCTS", [])
LEAD_POSTS = load("STUB_LEADS_POSTS", [])
ARGV_LOG = os.environ.get("STUB_ARGV_LOG", "")

if ARGV_LOG:
    with open(ARGV_LOG, "a", encoding="utf-8") as handle:
        handle.write(json.dumps(sys.argv) + "\n")


def reply(payload):
    sys.stdout.write(json.dumps(payload) + "\n")
    sys.stdout.flush()


print(json.dumps({"type": "ready"}), flush=True)

for line in sys.stdin:
    line = line.strip()
    if line == "":
        continue
    request = json.loads(line)
    request_id = request.get("id")
    op = request.get("op")

    if op == "quit":
        reply({"id": request_id, "ok": True, "quit": True})
        break
    if op == "ping":
        reply({"id": request_id, "ok": True, "pong": True})
        continue
    if op == "observe":
        watch = request.get("watch") or {}
        observation = OBSERVATIONS.get(watch.get("id"))
        if observation is None:
            reply(
                {
                    "id": request_id,
                    "ok": False,
                    "error": "no stub observation for " + str(watch.get("id")),
                }
            )
        else:
            reply({"id": request_id, "ok": True, "observation": observation})
        continue
    if op == "search":
        reply({"id": request_id, "ok": True, "products": SEARCH_PRODUCTS})
        continue
    if op == "leads":
        reply({"id": request_id, "ok": True, "posts": LEAD_POSTS})
        continue

    reply({"id": request_id, "ok": False, "error": "unknown op " + str(op)})
