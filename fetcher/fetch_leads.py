#!/usr/bin/env python3
"""Fetch recent posts from a Nitter timeline.

Usage: fetch_leads.py <nitter-url>

Prints one JSON line to stdout. Exits 0 on success, 1 on any failure.
"""

import json
import re
import sys
import time
from urllib.parse import urljoin

try:
    from cloakbrowser import launch
except Exception as err:  # noqa: BLE001 - the JSON contract covers import failures too
    print(json.dumps({"ok": False, "error": f"Cannot import cloakbrowser: {err}"}))
    sys.exit(1)

TIMEOUT_MS = 45_000
WAIT_MS = 30_000
INTERVAL_MS = 500
MAX_POSTS = 30
STATUS_HREF = re.compile(r"/status/(\d+)")


def wait_for_timeline(page, timeout_ms=WAIT_MS, interval_ms=INTERVAL_MS):
    deadline = time.monotonic() + timeout_ms / 1000
    while True:
        try:
            items = page.query_selector_all(".timeline-item")
        except Exception:
            items = []
        if items:
            return items
        if time.monotonic() >= deadline:
            return []
        time.sleep(interval_ms / 1000)


def read_post(item, base_url):
    link = item.query_selector(".tweet-date a")
    if link is None:
        return None
    href = link.get_attribute("href") or ""
    match = STATUS_HREF.search(href)
    if match is None:
        return None
    content = item.query_selector(".tweet-content")
    text = content.inner_text().strip() if content is not None else ""
    return {
        "id": match.group(1),
        "at": link.get_attribute("title") or "",
        "text": text,
        "url": urljoin(base_url, href),
    }


def fetch(url):
    browser = launch(headless=True)
    try:
        page = browser.new_page()
        navigation_error = None
        try:
            page.goto(url, wait_until="domcontentloaded", timeout=TIMEOUT_MS)
        except Exception as err:  # noqa: BLE001 - the bot check can interrupt navigation
            navigation_error = err
        items = wait_for_timeline(page)
        if not items:
            detail = f": {navigation_error}" if navigation_error is not None else ""
            raise ValueError(f"No timeline items after {WAIT_MS // 1000} seconds{detail}")

        posts = []
        for item in items:
            try:
                post = read_post(item, url)
            except Exception:
                post = None
            if post is None:
                continue
            posts.append(post)
            if len(posts) >= MAX_POSTS:
                break
        if not posts:
            raise ValueError("No timeline item had a status link")
        return {"ok": True, "posts": posts}
    finally:
        browser.close()


def main(argv):
    if len(argv) != 2:
        print(json.dumps({"ok": False, "error": "Usage: fetch_leads.py <nitter-url>"}))
        return 1
    try:
        payload = fetch(argv[1])
    except Exception as err:  # noqa: BLE001 - every failure becomes one JSON line
        print(json.dumps({"ok": False, "error": str(err)}))
        return 1
    print(json.dumps(payload))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
