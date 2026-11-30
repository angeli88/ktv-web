from __future__ import annotations

import json
import os
import re
import time
import urllib.parse
import urllib.request
from dataclasses import dataclass

from .text import normalize_key, parse_lyrics


CJK_RE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]")
SYNCED_RE = re.compile(r"\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]")
USER_AGENT = "ktv-web/1.0 (local karaoke pipeline)"


class ProviderError(RuntimeError):
    pass


@dataclass
class Candidate:
    provider_id: str
    title: str
    artist: str
    duration: float
    score: float
    synced: bool | None = None


def _timeout() -> float:
    try:
        value = float(os.environ.get("KTV_LYRIC_TIMEOUT", "10"))
    except ValueError:
        value = 10.0
    return min(60.0, max(2.0, value))


def _base(env_name: str, fallback: str) -> str:
    return (os.environ.get(env_name) or fallback).rstrip("/")


def _get_json(url: str, *, retries: int = 0, timeout: float | None = None):
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    hostname = urllib.parse.urlparse(url).hostname
    if hostname in {"127.0.0.1", "localhost", "::1"}:
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    else:
        opener = urllib.request.build_opener()
    backoff = (2.0, 5.0, 10.0)
    for attempt in range(retries + 1):
        try:
            with opener.open(request, timeout=timeout or _timeout()) as response:
                return json.loads(response.read().decode("utf-8"))
        except Exception as error:
            status = getattr(error, "code", None)
            if status == 429 and attempt < retries:
                time.sleep(backoff[min(attempt, len(backoff) - 1)])
                continue
            raise ProviderError(str(error)) from error
    raise ProviderError("请求失败")


def _has_cjk(value: str) -> bool:
    return bool(CJK_RE.search(value or ""))


def _candidate_score(
    title: str,
    artist: str,
    duration: float,
    candidate_title: str,
    candidate_artist: str,
    candidate_duration: float,
) -> float:
    score = 0.0
    wanted_title = normalize_key(title)
    found_title = normalize_key(candidate_title)
    if wanted_title and found_title:
        if wanted_title == found_title:
            score += 10
        elif wanted_title in found_title or found_title in wanted_title:
            score += 5
        else:
            score -= 2
    else:
        score -= 2

    wanted_artist = normalize_key(artist)
    found_artist = normalize_key(candidate_artist)
    if wanted_artist and found_artist:
        if wanted_artist == found_artist:
            score += 5
        elif wanted_artist in found_artist or found_artist in wanted_artist:
            score += 3

    if duration > 0 and candidate_duration > 0:
        difference = abs(duration - candidate_duration)
        if difference <= 2:
            score += 6
        elif difference <= 5:
            score += 4
        elif difference <= 10:
            score += 2
        elif difference > 30:
            score -= 8

    if _has_cjk(title) and _has_cjk(candidate_title):
        score += 1
    return score


def _queries(title: str, artist: str) -> list[str]:
    values = []
    if artist:
        values.append(f"{title} {artist}".strip())
    if title:
        values.append(title.strip())
    result = []
    for value in values:
        if value and value not in result:
            result.append(value)
    return result


def _lyrics(raw: str) -> list[str]:
    return parse_lyrics(str(raw or ""))


def _clean_header_lines(lines: list[str], title: str, artist: str) -> list[str]:
    if not lines:
        return lines
    headers = {
        normalize_key(f"{title} - {artist}"),
        normalize_key(f"{artist} - {title}"),
        normalize_key(artist),
    }
    headers.discard("")
    result = []
    for line in lines:
        key = normalize_key(line)
        if key in headers and len(result) < 3:
            continue
        if len(result) < 3 and " - " in line:
            wanted_title = normalize_key(title)
            wanted_artist = normalize_key(artist)
            if (wanted_title and wanted_title in key) or (
                wanted_artist and wanted_artist in key
            ):
                continue
        result.append(line)
    return result


def _result(
    *,
    lines: list[str],
    provider: str,
    source: str,
    candidate: Candidate,
    raw: str,
) -> dict:
    return {
        "lines": _clean_header_lines(lines, candidate.title, candidate.artist),
        "provider": provider,
        "providerId": candidate.provider_id,
        "trackName": candidate.title,
        "artistName": candidate.artist,
        "duration": round(candidate.duration, 3) if candidate.duration else None,
        "synced": bool(SYNCED_RE.search(raw)),
        "score": round(candidate.score, 2),
        "source": source,
    }


def _rank(candidates: list[Candidate]) -> list[Candidate]:
    unique = {}
    for candidate in candidates:
        if candidate.provider_id and candidate.provider_id not in unique:
            unique[candidate.provider_id] = candidate
    return sorted(unique.values(), key=lambda item: item.score, reverse=True)


def _netease_candidates_for_query(
    query: str,
    title: str,
    artist: str,
    duration: float,
    *,
    min_score: float,
) -> list[Candidate]:
    base = _base("KTV_NCM_API_URL", os.environ.get("NCM_API_URL") or "http://127.0.0.1:3000")
    candidates = []
    params = urllib.parse.urlencode({"keywords": query, "type": "1", "limit": "10"})
    payload = _get_json(f"{base}/cloudsearch?{params}")
    songs = (payload.get("result") or {}).get("songs") or []
    for song in songs:
        if not isinstance(song, dict):
            continue
        row_title = str(song.get("name") or "")
        artists = song.get("ar") or song.get("artists") or []
        row_artist = " / ".join(
            str(item.get("name") or "")
            for item in artists
            if isinstance(item, dict) and item.get("name")
        )
        try:
            row_duration = float(song.get("dt") or 0) / 1000
        except (TypeError, ValueError):
            row_duration = 0.0
        score = _candidate_score(title, artist, duration, row_title, row_artist, row_duration)
        if score >= min_score and song.get("id") is not None:
            candidates.append(
                Candidate(
                    provider_id=str(song["id"]),
                    title=row_title,
                    artist=row_artist,
                    duration=row_duration,
                    score=score,
                )
            )
    return _rank(candidates)


def _netease_candidates(title: str, artist: str, duration: float) -> list[Candidate]:
    candidates = []
    for query in _queries(title, artist):
        candidates.extend(
            _netease_candidates_for_query(
                query, title, artist, duration, min_score=6
            )
        )
    return _rank(candidates)


def search_netease_candidates(
    keyword: str,
    *,
    title: str = "",
    artist: str = "",
    duration: float = 0,
    limit: int = 8,
) -> list[Candidate]:
    candidates = _netease_candidates_for_query(
        keyword,
        title or keyword,
        artist,
        duration,
        min_score=float("-inf"),
    )
    return candidates[: max(1, limit)]


def fetch_netease_candidate(candidate: Candidate) -> dict | None:
    base = _base("KTV_NCM_API_URL", os.environ.get("NCM_API_URL") or "http://127.0.0.1:3000")
    payload = _get_json(
        f"{base}/lyric?{urllib.parse.urlencode({'id': candidate.provider_id})}"
    )
    lrc = payload.get("lrc") or {}
    raw = str(lrc.get("lyric") or "") if isinstance(lrc, dict) else ""
    if not raw:
        translation = payload.get("tlyric") or {}
        raw = str(translation.get("lyric") or "") if isinstance(translation, dict) else ""
    lines = _lyrics(raw)
    if not lines:
        return None
    result = _result(
        lines=lines,
        provider="网易云音乐",
        source="netease",
        candidate=candidate,
        raw=raw,
    )
    result["raw"] = raw
    return result


def fetch_netease(title: str, artist: str, duration: float) -> dict | None:
    candidates = _netease_candidates(title, artist, duration)
    last_error = None
    for candidate in candidates[:5]:
        try:
            result = fetch_netease_candidate(candidate)
        except ProviderError as error:
            last_error = error
            continue
        if result:
            return result
    if last_error:
        raise ProviderError(f"网易云歌词请求失败：{last_error}") from last_error
    return None


def _qq_candidates_for_query(
    query: str,
    title: str,
    artist: str,
    duration: float,
    *,
    min_score: float,
) -> list[Candidate]:
    base = _base("KTV_QQ_API_URL", os.environ.get("QQ_API_URL") or "http://127.0.0.1:8080")
    candidates = []
    params = urllib.parse.urlencode(
        {
            "keyword": query,
            "search_type": "0",
            "num": "10",
            "page": "1",
        }
    )
    payload = _get_json(f"{base}/search/search_by_type?{params}", retries=3)
    if payload.get("code") not in (None, 0):
        raise ProviderError(str(payload.get("msg") or f"code {payload.get('code')}"))
    songs = (payload.get("data") or {}).get("song") or []
    for song in songs:
        if not isinstance(song, dict):
            continue
        row_title = str(song.get("name") or song.get("title") or "")
        singers = song.get("singer") or []
        row_artist = " / ".join(
            str(item.get("name") or "")
            for item in singers
            if isinstance(item, dict) and item.get("name")
        )
        try:
            row_duration = float(song.get("interval") or 0)
        except (TypeError, ValueError):
            row_duration = 0.0
        score = _candidate_score(
            title, artist, duration, row_title, row_artist, row_duration
        )
        provider_id = song.get("mid") or song.get("id")
        if score >= min_score and provider_id:
            candidates.append(
                Candidate(
                    provider_id=str(provider_id),
                    title=row_title,
                    artist=row_artist,
                    duration=row_duration,
                    score=score,
                )
            )
    return _rank(candidates)


def _qq_candidates(title: str, artist: str, duration: float) -> list[Candidate]:
    server_candidates = _qq_candidates_via_server(title, artist, duration)
    if server_candidates is not None:
        return _rank(server_candidates)
    candidates = []
    for query in _queries(title, artist):
        candidates.extend(
            _qq_candidates_for_query(query, title, artist, duration, min_score=6)
        )
    return _rank(candidates)


def _server_base() -> str | None:
    configured = os.environ.get("KTV_LYRIC_SERVER_URL")
    if configured:
        return configured.rstrip("/")
    port = os.environ.get("PORT")
    return f"http://127.0.0.1:{port}" if port else None


def _qq_candidates_via_server_query(
    query: str,
    title: str,
    artist: str,
    duration: float,
    *,
    min_score: float = float("-inf"),
) -> list[Candidate] | None:
    base = _server_base()
    if not base:
        return None
    candidates = []
    params = urllib.parse.urlencode({"sources": "qq", "keyword": query})
    try:
        payload = _get_json(f"{base}/api/music/search?{params}", timeout=25)
    except ProviderError:
        return None
    tracks = payload.get("tracks") or []
    for track in tracks:
        if not isinstance(track, dict):
            continue
        row_title = str(track.get("title") or "")
        row_artist = str(track.get("artist") or "")
        try:
            row_duration = float(track.get("duration") or 0)
        except (TypeError, ValueError):
            row_duration = 0.0
        provider_id = track.get("qqId") or track.get("songid")
        score = _candidate_score(title, artist, duration, row_title, row_artist, row_duration)
        if score >= min_score and provider_id:
            candidates.append(
                Candidate(
                    provider_id=str(provider_id),
                    title=row_title,
                    artist=row_artist,
                    duration=row_duration,
                    score=score,
                )
            )
    return candidates


def _qq_candidates_via_server(
    title: str, artist: str, duration: float
) -> list[Candidate] | None:
    """Use the local Node bridge for QQ search so its cookie/429 gate is shared."""
    candidates = []
    for query in _queries(title, artist):
        rows = _qq_candidates_via_server_query(
            query, title, artist, duration, min_score=6
        )
        if rows is None:
            return None
        candidates.extend(rows)
    return candidates


def search_qq_candidates(
    keyword: str,
    *,
    title: str = "",
    artist: str = "",
    duration: float = 0,
    limit: int = 8,
) -> list[Candidate]:
    candidates = _qq_candidates_via_server_query(
        keyword, title or keyword, artist, duration
    )
    if candidates is None:
        candidates = _qq_candidates_for_query(
            keyword,
            title or keyword,
            artist,
            duration,
            min_score=float("-inf"),
        )
    return _rank(candidates)[: max(1, limit)]


def fetch_qq_candidate(candidate: Candidate) -> dict | None:
    base = _base("KTV_QQ_API_URL", os.environ.get("QQ_API_URL") or "http://127.0.0.1:8080")
    payload = _get_json(
        f"{base}/song/{urllib.parse.quote(candidate.provider_id)}/lyric",
        retries=3,
    )
    data = payload.get("data") or {}
    if not isinstance(data, dict) or payload.get("code") not in (None, 0):
        return None
    raw = str(data.get("lyric") or "")
    if not raw:
        return None
    if data.get("crypt") == 1:
        try:
            from .qq_qrc import decrypt_qq_qrc

            raw = decrypt_qq_qrc(raw)
        except Exception as error:
            raise ProviderError(f"QQ 歌词解密失败：{error}") from error
    lines = _lyrics(raw)
    if not lines:
        return None
    result = _result(
        lines=lines,
        provider="QQ音乐",
        source="qq",
        candidate=candidate,
        raw=raw,
    )
    result["raw"] = raw
    return result


def fetch_qq(title: str, artist: str, duration: float) -> dict | None:
    candidates = _qq_candidates(title, artist, duration)
    last_error = None
    for candidate in candidates[:5]:
        try:
            result = fetch_qq_candidate(candidate)
        except ProviderError as error:
            last_error = error
            continue
        if result:
            return result
    if last_error:
        raise ProviderError(f"QQ 音乐歌词请求失败：{last_error}") from last_error
    return None
