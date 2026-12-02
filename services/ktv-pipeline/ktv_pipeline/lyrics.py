from __future__ import annotations

import json
import logging
import os
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from .lyric_providers import (
    Candidate,
    fetch_netease,
    fetch_netease_candidate,
    fetch_qq,
    fetch_qq_candidate,
    search_netease_candidates,
    search_qq_candidates,
)
from .text import normalize_key, parse_lyrics, strip_leading_track_header


LRCLIB_BASE = os.environ.get("KTV_LRCLIB_URL", "https://lrclib.net").rstrip("/")
USER_AGENT = "ktv-web/1.0 (local karaoke pipeline)"
LOGGER = logging.getLogger(__name__)
SOURCE_ORDER = ("netease", "qq", "lrclib")
SOURCE_LABELS = {
    "netease": "网易云音乐",
    "qq": "QQ音乐",
    "lrclib": "LRCLIB",
}
SOURCE_ALIASES = {
    "netease": "netease",
    "ncm": "netease",
    "cloudmusic": "netease",
    "网易云": "netease",
    "网易云音乐": "netease",
    "qq": "qq",
    "qqmusic": "qq",
    "qq音乐": "qq",
    "lrclib": "lrclib",
}


class LyricsError(RuntimeError):
    pass


def _get_json(path: str, params: dict) -> object:
    url = f"{LRCLIB_BASE}{path}?{urllib.parse.urlencode(params)}"
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(request, timeout=25) as response:
        return json.loads(response.read().decode("utf-8"))


def _candidate_score(row: dict, title: str, artist: str, duration: float) -> float:
    score = 0.0
    if normalize_key(str(row.get("trackName") or "")) == normalize_key(title):
        score += 5
    if artist and normalize_key(str(row.get("artistName") or "")) == normalize_key(artist):
        score += 3
    try:
        difference = abs(float(row.get("duration") or 0) - duration)
    except (TypeError, ValueError):
        difference = 999
    if difference <= 2:
        score += 4
    elif difference <= 8:
        score += 2
    elif difference > 25:
        score -= 3
    if row.get("syncedLyrics"):
        score += 0.5
    return score


def _source_order() -> list[str]:
    raw = os.environ.get("KTV_LYRIC_SOURCES", "netease,qq,lrclib")
    result = []
    for value in raw.replace("，", ",").replace(" ", ",").split(","):
        source = SOURCE_ALIASES.get(value.strip().lower())
        if source and source not in result:
            result.append(source)
    return result or list(SOURCE_ORDER)


def _fetch_lrclib(title: str, artist: str, duration: float) -> dict | None:
    if not title:
        return None
    queries = [{"track_name": title, "artist_name": artist}] if artist else []
    queries.append({"track_name": title})
    seen: set[int] = set()
    candidates: list[tuple[float, dict]] = []
    errors: list[str] = []
    for query in queries:
        try:
            payload = _get_json("/api/search", query)
        except Exception as error:
            errors.append(str(error))
            continue
        if not isinstance(payload, list):
            continue
        for row in payload:
            if not isinstance(row, dict) or row.get("instrumental"):
                continue
            identity = row.get("id")
            if identity in seen:
                continue
            if identity is not None:
                seen.add(identity)
            if not (row.get("plainLyrics") or row.get("syncedLyrics")):
                continue
            candidates.append((_candidate_score(row, title, artist, duration), row))
    if not candidates:
        if errors:
            raise LyricsError(f"LRCLIB 请求失败：{errors[-1]}")
        return None
    candidates.sort(key=lambda item: item[0], reverse=True)
    best_score, best = candidates[0]
    if best_score < 2:
        return None
    raw = best.get("syncedLyrics") or best.get("plainLyrics") or ""
    lines = parse_lyrics(str(raw))
    if not lines:
        return None
    return {
        "lines": lines,
        "provider": "LRCLIB",
        "providerId": best.get("id"),
        "trackName": best.get("trackName"),
        "artistName": best.get("artistName"),
        "duration": best.get("duration"),
        "synced": bool(best.get("syncedLyrics")),
        "score": best_score,
        "source": "lrclib",
    }


def _search_lrclib(
    keyword: str,
    title: str,
    artist: str,
    duration: float,
    limit: int = 8,
) -> list[Candidate]:
    payload = _get_json("/api/search", {"q": keyword})
    if not isinstance(payload, list):
        return []
    seen: set[str] = set()
    candidates: list[Candidate] = []
    for row in payload:
        if not isinstance(row, dict) or row.get("instrumental"):
            continue
        provider_id = row.get("id")
        if provider_id is None or str(provider_id) in seen:
            continue
        seen.add(str(provider_id))
        if not (row.get("plainLyrics") or row.get("syncedLyrics")):
            continue
        row_title = str(row.get("trackName") or "")
        row_artist = str(row.get("artistName") or "")
        try:
            row_duration = float(row.get("duration") or 0)
        except (TypeError, ValueError):
            row_duration = 0.0
        score = _candidate_score(row, title or keyword, artist, duration)
        candidates.append(
            Candidate(
                provider_id=str(provider_id),
                title=row_title,
                artist=row_artist,
                duration=row_duration,
                score=score,
                synced=bool(row.get("syncedLyrics")),
            )
        )
    candidates.sort(key=lambda item: item.score, reverse=True)
    return candidates[: max(1, limit)]


def _fetch_lrclib_candidate(candidate: Candidate) -> dict | None:
    payload = _get_json(
        f"/api/get/{urllib.parse.quote(candidate.provider_id)}",
        {},
    )
    if not isinstance(payload, dict) or payload.get("instrumental"):
        return None
    raw = str(payload.get("syncedLyrics") or payload.get("plainLyrics") or "")
    lines = parse_lyrics(raw)
    if not lines:
        return None
    return {
        "lines": lines,
        "provider": "LRCLIB",
        "providerId": str(payload.get("id") or candidate.provider_id),
        "trackName": payload.get("trackName") or candidate.title,
        "artistName": payload.get("artistName") or candidate.artist,
        "duration": payload.get("duration") or candidate.duration or None,
        "synced": bool(payload.get("syncedLyrics") or candidate.synced),
        "score": None,
        "source": "lrclib",
        "raw": raw,
    }


def _candidate_json(source: str, candidate: Candidate) -> dict:
    return {
        "key": f"{source}:{candidate.provider_id}",
        "source": source,
        "provider": SOURCE_LABELS.get(source, source),
        "providerId": candidate.provider_id,
        "title": candidate.title,
        "artist": candidate.artist,
        "duration": round(candidate.duration, 3) if candidate.duration else None,
        "synced": candidate.synced,
        "score": round(candidate.score, 2),
    }


def search_lyric_candidates(
    *,
    keyword: str = "",
    title: str = "",
    artist: str = "",
    duration: float = 0,
) -> dict:
    query = str(keyword or "").strip()
    if not query:
        query = " ".join(value for value in (title.strip(), artist.strip()) if value)
    if not query:
        raise LyricsError("请输入歌名、歌手或歌词搜索关键词")
    duration = max(0.0, float(duration or 0))

    def run_source(source: str):
        if source == "netease":
            return search_netease_candidates(
                query, title=title, artist=artist, duration=duration
            )
        if source == "qq":
            return search_qq_candidates(
                query, title=title, artist=artist, duration=duration
            )
        return _search_lrclib(query, title, artist, duration)

    groups: dict[str, list[Candidate]] = {}
    errors: list[str] = []
    with ThreadPoolExecutor(max_workers=3) as pool:
        futures = {
            pool.submit(run_source, source): source for source in SOURCE_ORDER
        }
        for future in as_completed(futures):
            source = futures[future]
            try:
                groups[source] = future.result()
            except Exception as error:
                LOGGER.info("lyrics search: %s failed: %s", source, error)
                groups[source] = []
                errors.append(f"{SOURCE_LABELS.get(source, source)}：{error}")

    candidates = []
    seen: set[str] = set()
    index = 0
    while len(candidates) < 15:
        added = False
        for source in SOURCE_ORDER:
            rows = groups.get(source) or []
            if index >= len(rows):
                continue
            item = rows[index]
            key = f"{source}:{item.provider_id}"
            if key not in seen:
                seen.add(key)
                candidates.append(_candidate_json(source, item))
            added = True
        if not added:
            break
        index += 1

    return {"keyword": query, "candidates": candidates, "errors": errors}


def fetch_lyric_candidate(
    *,
    source: str,
    provider_id: str,
    title: str = "",
    artist: str = "",
    duration: float = 0,
) -> dict:
    normalized = SOURCE_ALIASES.get(str(source or "").strip().lower())
    provider_id = str(provider_id or "").strip()
    if not normalized or not provider_id:
        raise LyricsError("歌词候选参数无效")
    candidate = Candidate(
        provider_id=provider_id,
        title=str(title or "").strip(),
        artist=str(artist or "").strip(),
        duration=max(0.0, float(duration or 0)),
        score=0,
    )
    if normalized == "netease":
        result = fetch_netease_candidate(candidate)
    elif normalized == "qq":
        result = fetch_qq_candidate(candidate)
    else:
        result = _fetch_lrclib_candidate(candidate)
    if not result:
        raise LyricsError("这个候选没有可用歌词，请换一个版本")
    return result


def fetch_lyrics(
    title: str,
    artist: str,
    duration: float,
    *,
    sources: list[str] | None = None,
) -> dict:
    if not title:
        raise LyricsError("缺少歌名，无法自动查找歌词")
    order = sources or _source_order()
    errors: list[str] = []
    for source in order:
        label = SOURCE_LABELS.get(source, source)
        LOGGER.info("lyrics: trying %s", source)
        try:
            if source == "netease":
                result = fetch_netease(title, artist, duration)
            elif source == "qq":
                result = fetch_qq(title, artist, duration)
            elif source == "lrclib":
                result = _fetch_lrclib(title, artist, duration)
            else:
                continue
        except Exception as error:
            LOGGER.info("lyrics: %s failed: %s", source, error)
            errors.append(f"{label}：{error}")
            continue
        if result:
            LOGGER.info(
                "lyrics: selected %s (%s)",
                result.get("provider"),
                result.get("trackName"),
            )
            return result
        errors.append(f"{label}：未找到匹配歌词")
    detail = "；".join(errors[-3:])
    raise LyricsError(
        f"未找到可用歌词{('（' + detail + '）') if detail else ''}，请在制作页粘贴本版本歌词"
    )


def prepare_lyrics(
    *,
    title: str,
    artist: str,
    duration: float,
    raw: str | None,
    output: Path,
    sources: list[str] | None = None,
) -> dict:
    if raw and raw.strip():
        lines = parse_lyrics(raw)
        if not lines:
            raise LyricsError("粘贴的歌词没有有效正文")
        result = {
            "lines": lines,
            "provider": "manual",
            "providerId": None,
            "synced": "[" in raw and "]" in raw,
            "score": None,
            "source": "manual",
        }
    else:
        result = fetch_lyrics(title, artist, duration, sources=sources)
    result["lines"] = strip_leading_track_header(
        result["lines"], title=title, artist=artist
    )
    if not result["lines"]:
        raise LyricsError("歌词只有歌名或制作信息，没有可对齐的正文")
    output.write_text("\n".join(result["lines"]) + "\n", encoding="utf-8")
    return result
