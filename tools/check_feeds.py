#!/usr/bin/env python3
"""Verify that every configured content source actually has a feed.

Run this before trusting the feed list, and again any time the app reports a
quiet source:

    python3 tools/check_feeds.py

Exit code 0 means every source returned items. Exit code 1 means at least one
source is dead or empty, with a line per source so it can be pruned.
"""

from __future__ import annotations

import json
import os
import re
import sys
import urllib.error
import urllib.request
from pathlib import Path

UA = "Mozilla/5.0 (compatible; Uplift/1.0; +https://uplift.us.ci)"
HERE = Path(__file__).resolve()


def find_server_module() -> Path:
    """Locate server/src/services/feed.py by walking up from this script."""
    env = Path(os.environ.get("UPLIFT_SERVER_FEED", "")) if os.environ.get("UPLIFT_SERVER_FEED") else None
    if env and env.is_file():
        return env
    for base in [HERE.parent, *HERE.parents]:
        candidate = base / "server" / "src" / "services" / "feed.py"
        if candidate.is_file():
            return candidate
    raise SystemExit("could not find server/src/services/feed.py from " + str(HERE))


SERVER = find_server_module()


def read_sources() -> dict:
    """Read the source lists out of the server module without importing it."""
    text = SERVER.read_text(encoding="utf-8")
    sources: dict = {"rss": [], "reddit": [], "devto": []}

    block = re.search(r"POSITIVE_RSS_FEEDS = \[(.*?)\n\]", text, re.DOTALL)
    if block:
        for name, url in re.findall(r"name:\s*'([^']+)',\s*url:\s*'([^']+)'", block.group(1)):
            sources["rss"].append((name, url))
    block = re.search(r"POSITIVE_REDDIT_SUBS = \[(.*?)\]", text, re.DOTALL)
    if block:
        sources["reddit"] = re.findall(r"'([^']+)'", block.group(1))
    block = re.search(r"POSITIVE_DEVTO_TAGS = \[(.*?)\]", text, re.DOTALL)
    if block:
        sources["devto"] = re.findall(r"'([^']+)'", block.group(1))
    return sources


def get(url: str, timeout: int = 25) -> tuple[int, str]:
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "*/*"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.status, resp.read(800_000).decode("utf-8", "replace")


def check_rss(name: str, url: str) -> tuple[str, int, str]:
    try:
        status, body = get(url)
    except urllib.error.HTTPError as exc:
        return f"HTTP {exc.code}", 0, name
    except Exception as exc:
        return type(exc).__name__, 0, name
    items = len(re.findall(r"<item[\s>]", body)) or len(re.findall(r"<entry[\s>]", body))
    return str(status), items, name


def check_reddit(sub: str) -> tuple[str, int, str]:
    try:
        status, body = get(f"https://www.reddit.com/r/{sub}/hot.json?limit=3")
    except urllib.error.HTTPError as exc:
        return f"HTTP {exc.code}", 0, sub
    except Exception as exc:
        return type(exc).__name__, 0, sub
    try:
        posts = len(json.loads(body)["data"]["children"])
    except (json.JSONDecodeError, KeyError):
        posts = 0
    return str(status), posts, sub


def check_devto(tag: str) -> tuple[str, int, str]:
    try:
        status, body = get(f"https://dev.to/api/articles?tag={tag}&per_page=3")
    except urllib.error.HTTPError as exc:
        return f"HTTP {exc.code}", 0, tag
    except Exception as exc:
        return type(exc).__name__, 0, tag
    try:
        count = len(json.loads(body))
    except json.JSONDecodeError:
        count = 0
    return str(status), count, tag


def main() -> int:
    sources = read_sources()
    rows: list[tuple[str, int, str]] = []
    for name, url in sources["rss"]:
        rows.append(check_rss(name, url))
    for sub in sources["reddit"]:
        rows.append(check_reddit(sub))
    for tag in sources["devto"]:
        rows.append(check_devto(tag))

    width = max(len(r[2]) for r in rows) if rows else 20
    dead = 0
    for status, count, name in rows:
        state = "ok" if count > 0 else "DEAD"
        if count == 0:
            dead += 1
        print(f"{name:<{width}}  {status:>8}  items={count:<4}  {state}")
    print(f"\n{len(rows) - dead} of {len(rows)} sources returned items, {dead} dead")
    return 1 if dead else 0


if __name__ == "__main__":
    sys.exit(main())