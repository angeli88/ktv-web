from __future__ import annotations

from typing import Any

from bilibili_api import favorite_list, user

from .auth import get_credential
from .search import map_search_video


def _require_credential():
    cred = get_credential(optional=True)
    if not cred or not getattr(cred, "sessdata", ""):
        raise PermissionError("未登录 B 站，请先到「设置」扫码登录")
    return cred


async def _self_uid(cred) -> int:
    uid = getattr(cred, "dedeuserid", "") or ""
    if uid:
        return int(uid)
    info = await user.get_self_info(cred)
    return int(info["mid"])


def map_favorite(item: dict[str, Any]) -> dict[str, Any] | None:
    if not isinstance(item, dict):
        return None
    fid = item.get("id") or item.get("media_id")
    title = str(item.get("title") or "").strip()
    if not fid or not title:
        return None
    cover = item.get("cover") or None
    if isinstance(cover, str) and cover.startswith("//"):
        cover = f"https:{cover}"
    return {
        "id": int(fid),
        "title": title,
        "cover": cover,
        "mediaCount": item.get("media_count"),
    }


async def list_favorites() -> dict[str, Any]:
    cred = _require_credential()
    uid = await _self_uid(cred)
    data = await favorite_list.get_video_favorite_list(uid=uid, credential=cred)
    raw_list = (data or {}).get("list") or []
    favorites = [f for f in (map_favorite(i) for i in raw_list) if f]
    return {"favorites": favorites}


async def list_favorite_tracks(media_id: int, page: int = 1) -> dict[str, Any]:
    cred = _require_credential()
    pg = max(1, int(page))
    data = await favorite_list.get_video_favorite_list_content(
        media_id=int(media_id), page=pg, credential=cred
    )
    medias = (data or {}).get("medias") or []
    tracks = []
    for idx, item in enumerate(medias):
        # 与搜索结构对齐：title/owner.name/cover/bvid/duration
        mapped = map_search_video(
            {
                "bvid": item.get("bvid"),
                "aid": item.get("aid") or item.get("id"),
                "title": item.get("title"),
                "uname": (item.get("upper") or {}).get("name") or item.get("author"),
                "pic": item.get("cover"),
                "duration": item.get("duration"),
                "play": item.get("cnt_info", {}).get("play") if isinstance(item.get("cnt_info"), dict) else None,
            },
            idx,
            (pg - 1) * 20,
        )
        if mapped:
            tracks.append(mapped)
    has_more = bool((data or {}).get("has_more"))
    return {"tracks": tracks, "hasMore": has_more, "page": pg}
