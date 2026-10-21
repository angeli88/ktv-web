from __future__ import annotations

import re
from typing import Any

from bilibili_api import search as bili_search
from bilibili_api import hot

from .auth import get_credential

_TAG_RE = re.compile(r"<[^>]+>")


def _clean_title(title: str) -> str:
    return _TAG_RE.sub("", title or "").strip()


def _parse_duration(raw: Any) -> int | None:
    if raw is None:
        return None
    if isinstance(raw, (int, float)):
        return int(raw)
    text = str(raw).strip()
    if not text:
        return None
    if text.isdigit():
        return int(text)
    parts = text.split(":")
    try:
        nums = [int(p) for p in parts]
    except ValueError:
        return None
    total = 0
    for n in nums:
        total = total * 60 + n
    return total


def map_search_video(item: dict[str, Any], idx: int, base_index: int = 0) -> dict[str, Any] | None:
    bvid = item.get("bvid") or item.get("BV") or ""
    if not bvid:
        return None
    author = item.get("author") or item.get("uname") or ""
    if not author and isinstance(item.get("owner"), dict):
        author = item["owner"].get("name") or ""
    cover = item.get("pic") or item.get("cover") or None
    if isinstance(cover, str) and cover.startswith("//"):
        cover = f"https:{cover}"
    return {
        "uid": f"bilibili-{bvid}",
        "source": "bilibili",
        "songid": bvid,
        "bvid": bvid,
        "aid": item.get("aid") or item.get("id"),
        "title": _clean_title(item.get("title") or ""),
        "artist": author,
        "album": "",
        "cover": cover,
        "duration": _parse_duration(item.get("duration")),
        "mediaType": "video",
        "play": item.get("play") or item.get("view"),
        "displayIndex": base_index + idx + 1,
    }


async def search_video(keyword: str, page: int = 1, *, order: str | None = None, duration: int | None = None) -> dict[str, Any]:
    kw = keyword.strip()
    if not kw:
        return {"tracks": [], "hasMore": False, "page": 1}
    pg = max(1, page)
    # Search order enum differs across versions; pass raw kwargs cautiously.
    kwargs: dict[str, Any] = {
        "keyword": kw,
        "page": pg,
        "page_size": 20,
    }
    if order:
        kwargs["order_type"] = order
    if duration is not None:
        kwargs["duration"] = duration

    data = await bili_search.search_by_type(
        kw,
        search_type=bili_search.SearchObjectType.VIDEO,
        page=pg,
        page_size=20,
    )

    result = data.get("result") if isinstance(data, dict) else None
    items: list[dict[str, Any]] = []
    if isinstance(result, list):
        items = [x for x in result if isinstance(x, dict)]
    elif isinstance(data, dict) and isinstance(data.get("data"), list):
        items = [x for x in data["data"] if isinstance(x, dict)]

    base = (pg - 1) * 20
    tracks = []
    for idx, item in enumerate(items):
        mapped = map_search_video(item, idx, base)
        if mapped:
            mapped["keyword"] = kw
            tracks.append(mapped)
    return {"tracks": tracks, "hasMore": len(items) >= 20, "page": pg}


async def search_hot(limit: int = 20) -> dict[str, Any]:
    items: list[dict[str, Any]] = []
    try:
        data = await hot.get_hot_search()
        raw = data.get("list") or data.get("trending_list") or data.get("data") or []
        if isinstance(raw, dict):
            raw = raw.get("list") or []
        for i, it in enumerate(raw[:limit]):
            if not isinstance(it, dict):
                continue
            items.append({
                "rank": i + 1,
                "keyword": it.get("keyword") or it.get("show_name") or it.get("word") or "",
                "icon": it.get("icon") or None,
            })
    except Exception:  # noqa: BLE001
        pass
    return {"items": [x for x in items if x.get("keyword")]}


async def search_suggest(term: str) -> dict[str, Any]:
    term = term.strip()
    if not term:
        return {"items": []}
    try:
        data = await bili_search.get_suggest(term)
    except Exception:  # noqa: BLE001
        return {"items": []}
    items = []
    raw = data.get("tag") or data.get("result") or data or []
    if isinstance(raw, dict):
        raw = raw.get("tag") or []
    for it in raw:
        if isinstance(it, dict):
            value = it.get("value") or it.get("name") or it.get("term")
            if value:
                items.append({"term": value})
        elif isinstance(it, str):
            items.append({"term": it})
    return {"items": items}
