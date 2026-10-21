from __future__ import annotations

import asyncio
import os
import re
from pathlib import Path
from typing import Any

import aiohttp
from bilibili_api import video
from bilibili_api.exceptions import ResponseCodeException

from .auth import get_credential

REFERER = "https://www.bilibili.com/"
USER_AGENT = "Bilibili Freedoooooom/MarkII"
_BVID_RE = re.compile(r"\bBV[0-9A-Za-z]{10}\b")


def extract_bvid(raw: str) -> str:
    match = _BVID_RE.search(raw or "")
    if not match:
        raise ValueError(f"无法解析 BV 号: {raw}")
    return match.group(0)


def _sanitize_filename(title: str) -> str:
    title = re.sub(r'[<>:"/\\|?*]', "_", title)
    title = title.strip(". ")
    return title[:120] or "bilibili"


async def get_video_info(bvid: str) -> dict[str, Any]:
    bvid = extract_bvid(bvid)
    cred = get_credential(optional=True)
    v = video.Video(bvid=bvid, credential=cred)
    info = await v.get_info()
    pages = await v.get_pages()
    first = pages[0] if pages else {}
    owner = info.get("owner") or {}
    cover = info.get("pic")
    if isinstance(cover, str) and cover.startswith("//"):
        cover = f"https:{cover}"
    return {
        "bvid": bvid,
        "aid": info.get("aid"),
        "title": info.get("title") or bvid,
        "artist": owner.get("name") or "",
        "cover": cover,
        "duration": info.get("duration") or first.get("duration") or 0,
        "cid": first.get("cid"),
        "pages": [
            {
                "cid": p.get("cid"),
                "page": p.get("page"),
                "part": p.get("part"),
                "duration": p.get("duration"),
            }
            for p in pages
        ],
        "desc": info.get("desc") or "",
    }


def _pick_best(items: list[dict[str, Any]], prefer_id: int | None = None) -> dict[str, Any] | None:
    if not items:
        return None
    if prefer_id is not None:
        for it in items:
            if it.get("id") == prefer_id:
                return it
    return sorted(items, key=lambda x: int(x.get("id") or 0), reverse=True)[0]


def _stream_url(item: dict[str, Any] | None) -> str | None:
    if not item:
        return None
    url = item.get("baseUrl") or item.get("base_url") or item.get("url")
    if url:
        return url
    backup = item.get("backupUrl") or item.get("backup_url") or []
    if isinstance(backup, list) and backup:
        return backup[0]
    return None


async def get_playurl(bvid: str, cid: int | None = None, qn: int = 80) -> dict[str, Any]:
    bvid = extract_bvid(bvid)
    cred = get_credential(optional=True)
    v = video.Video(bvid=bvid, credential=cred)
    if not cid:
        pages = await v.get_pages()
        if not pages:
            raise ValueError("视频无可用分P")
        cid = int(pages[0]["cid"])

    try:
        download = await v.get_download_url(cid=cid)
    except Exception:
        # page_index is 0-based
        download = await v.get_download_url(page_index=0)

    dash = download.get("dash") if isinstance(download, dict) else None
    video_list = []
    audio_list = []
    if isinstance(dash, dict):
        for it in dash.get("video") or []:
            video_list.append({
                "id": it.get("id"),
                "url": _stream_url(it),
                "codecs": it.get("codecs"),
                "bandwidth": it.get("bandwidth"),
                "width": it.get("width"),
                "height": it.get("height"),
            })
        for it in dash.get("audio") or []:
            audio_list.append({
                "id": it.get("id"),
                "url": _stream_url(it),
                "bandwidth": it.get("bandwidth"),
                "codecs": it.get("codecs"),
            })

    durl = None
    if download.get("durl"):
        first = download["durl"][0]
        durl = {
            "url": first.get("url"),
            "size": first.get("size"),
            "length": first.get("length"),
        }

    selected_video = _pick_best(video_list, prefer_id=qn)
    selected_audio = _pick_best(audio_list)
    audio_url = selected_audio.get("url") if selected_audio else None
    video_url = selected_video.get("url") if selected_video else None
    if not audio_url and durl:
        audio_url = durl.get("url")
        video_url = video_url or durl.get("url")

    return {
        "bvid": bvid,
        "cid": cid,
        "duration": download.get("timelength") or 0,
        "dash": {"video": video_list, "audio": audio_list},
        "durl": durl,
        "accept_quality": download.get("accept_quality") or [x.get("id") for x in video_list],
        "selected": {
            "video_qn": selected_video.get("id") if selected_video else None,
            "audio_id": selected_audio.get("id") if selected_audio else None,
            "audioUrl": audio_url,
            "videoUrl": video_url,
        },
    }


async def download_media(
    bvid: str,
    *,
    mode: str = "audio",
    qn: int = 80,
    out_dir: str | None = None,
) -> dict[str, Any]:
    info = await get_video_info(bvid)
    play = await get_playurl(bvid, cid=info.get("cid"), qn=qn)
    selected = play.get("selected") or {}
    url = selected.get("audioUrl") if mode == "audio" else selected.get("videoUrl")
    if not url:
        url = selected.get("videoUrl") or selected.get("audioUrl")
    if not url:
        raise RuntimeError("未获取到可下载地址")

    target_dir = Path(out_dir or (Path.cwd() / "downloads"))
    target_dir.mkdir(parents=True, exist_ok=True)
    safe = _sanitize_filename(info.get("title") or bvid)
    ext = "m4a" if mode == "audio" else "mp4"
    out_file = target_dir / f"{safe}.{ext}"

    headers = {
        "Referer": REFERER,
        "User-Agent": USER_AGENT,
    }
    timeout = aiohttp.ClientTimeout(total=180)
    async with aiohttp.ClientSession(timeout=timeout) as session:
        async with session.get(url, headers=headers) as resp:
            resp.raise_for_status()
            with out_file.open("wb") as f:
                async for chunk in resp.content.iter_chunked(1024 * 256):
                    f.write(chunk)

    return {
        "bvid": info["bvid"],
        "title": info["title"],
        "artist": info["artist"],
        "cover": info.get("cover"),
        "path": str(out_file.resolve()),
        "mode": mode,
        "size": out_file.stat().st_size,
    }


async def get_playable_details(track: dict[str, Any]) -> dict[str, Any]:
    bvid = track.get("bvid") or track.get("songid") or track.get("uid", "").replace("bilibili-", "")
    info = await get_video_info(str(bvid))
    play = await get_playurl(info["bvid"], cid=info.get("cid"))
    selected = play.get("selected") or {}
    audio_url = selected.get("audioUrl")
    video_url = selected.get("videoUrl")
    # B站点歌以看 MV/视频为主；DASH 场景下音视频分流，前端需双轨同步。
    media_type = "video" if video_url else ("audio" if audio_url else "audio")
    return {
        **track,
        "bvid": info["bvid"],
        "songid": info["bvid"],
        "title": info["title"] or track.get("title"),
        "artist": info["artist"] or track.get("artist"),
        "cover": info.get("cover") or track.get("cover"),
        "duration": info.get("duration") or 0,
        "mediaType": media_type,
        "audioUrl": audio_url,
        "videoUrl": video_url or (None if audio_url else None),
        "lrc": None,
        "cid": info.get("cid"),
        "detailsLoaded": True,
    }
