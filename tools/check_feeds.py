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
import urllib.parse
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


def check_google_news(q: str, locale: str) -> tuple[str, int, str]:
    lang, region = locale.split("-")
    url = ("https://news.google.com/rss/search?q=" + urllib.parse.quote(q)
           + f"&hl={lang}-{region}&gl={region}&ceid={region}:{lang}")
    try:
        status, body = get(url)
        items = len(re.findall(r"<item[\s>]", body))
        return str(status), items, f"gn:{q}"
    except urllib.error.HTTPError as exc:
        return f"HTTP {exc.code}", 0, f"gn:{q}"
    except Exception as exc:
        return type(exc).__name__, 0, f"gn:{q}"


def check_lemmy(instance: str) -> tuple[str, int, str]:
    try:
        status, body = get(f"{instance}/api/v3/post/list?limit=25&sort=Hot&type=Local",
                           timeout=20)
        posts = len(json.loads(body).get("posts", []))
        return str(status), posts, f"lemmy:{instance}"
    except urllib.error.HTTPError as exc:
        return f"HTTP {exc.code}", 0, f"lemmy:{instance}"
    except Exception as exc:
        return type(exc).__name__, 0, f"lemmy:{instance}"


def check_mastodon_tag(host: str, tag: str) -> tuple[str, int, str]:
    try:
        status, body = get(f"https://{host}/api/v1/timelines/tag/{tag}?limit=5")
        return str(status), len(json.loads(body)), f"{host} #{tag}"
    except urllib.error.HTTPError as exc:
        return f"HTTP {exc.code}", 0, f"{host} #{tag}"
    except Exception as exc:
        return type(exc).__name__, 0, f"{host} #{tag}"


def main() -> int:
    sources = read_sources()
    rows: list[tuple[str, int, str]] = []
    for name, url in sources["rss"]:
        rows.append(check_rss(name, url))
    for sub in sources["reddit"]:
        rows.append(check_reddit(sub))
    for tag in sources["devto"]:
        rows.append(check_devto(tag))
    # Free pack: Google News queries, Lemmy and Mastodon tags.
    src = SERVER.parent / "upliftSources.ts"
    if src.is_file():
        text = src.read_text(encoding="utf-8")
        for q, locale in re.findall(
                r"\{\s*q:\s*'([^']+)',\s*category:\s*'[^']+',\s*locale:\s*'([^']+)'\s*\}", text):
            rows.append(check_google_news(q, locale))
        for inst in re.findall(r"const LEMMY_INSTANCES = \[(.*?)\]", text, re.DOTALL):
            for host in re.findall(r"'(https://[^']+)'", inst):
                rows.append(check_lemmy(host))
        for tag in re.findall(r"const MASTODON_TAGS = \[(.*?)\]", text, re.DOTALL):
            for name in re.findall(r"'([^']+)'", tag):
                rows.append(check_mastodon_tag("mastodon.social", name))
    # JSON APIs behind the science, books and fun cards.
    for name, url in (
        ("spaceflight", "https://api.spaceflightnewsapi.net/v4/articles?limit=3"),
        ("openlibrary", "https://openlibrary.org/search.json?q=hope&limit=3"),
        ("dogceo", "https://dog.ceo/api/breeds/image/random/3"),
    ):
        try:
            status, body = get(url)
            rows.append((str(status), 1 if body else 0, name))
        except urllib.error.HTTPError as exc:
            rows.append((f"HTTP {exc.code}", 0, name))
        except Exception as exc:
            rows.append((type(exc).__name__, 0, name))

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