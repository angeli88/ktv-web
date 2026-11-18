from __future__ import annotations

from typing import Any, Literal

from fastapi import FastAPI, Query
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from . import auth, favorites, media, search
from .envelope import err, ok

app = FastAPI(title="bilibili-bridge", version="0.1.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


class CookieLoginBody(BaseModel):
    cookie: str = Field(min_length=8)


class DownloadBody(BaseModel):
    bvid: str
    mode: Literal["audio", "video"] = "audio"
    qn: int = 80
    out_dir: str | None = None


class DetailsBody(BaseModel):
    track: dict[str, Any]


@app.get("/health")
async def health() -> dict[str, Any]:
    return ok({"service": "bilibili-bridge"})


@app.post("/login/qr/start")
async def login_qr_start() -> dict[str, Any]:
    try:
        return ok(await auth.qr_start())
    except Exception as exc:  # noqa: BLE001
        return err("upstream_error", f"生成二维码失败: {exc}")


@app.get("/login/qr/poll")
async def login_qr_poll(auth_code: str = Query(...)) -> dict[str, Any]:
    try:
        return ok(await auth.qr_poll(auth_code))
    except Exception as exc:  # noqa: BLE001
        return err("upstream_error", f"轮询失败: {exc}")


@app.get("/login/status")
async def login_status() -> dict[str, Any]:
    try:
        return ok(await auth.login_status())
    except Exception as exc:  # noqa: BLE001
        return err("upstream_error", f"状态查询失败: {exc}")


@app.post("/login/cookie")
async def login_cookie(body: CookieLoginBody) -> dict[str, Any]:
    try:
        return ok(await auth.login_by_cookie(body.cookie))
    except ValueError as exc:
        return err("invalid_input", str(exc))
    except Exception as exc:  # noqa: BLE001
        return err("upstream_error", f"Cookie 登录失败: {exc}")


@app.post("/login/logout")
async def login_logout() -> dict[str, Any]:
    return ok(await auth.logout())


@app.get("/search/video")
async def search_video(
    q: str = Query(..., min_length=1),
    page: int = Query(1, ge=1),
    order: str | None = None,
    duration: int | None = None,
) -> dict[str, Any]:
    try:
        return ok(await search.search_video(q, page, order=order, duration=duration))
    except Exception as exc:  # noqa: BLE001
        return err("upstream_error", f"搜索失败: {exc}")


@app.get("/search/hot")
async def search_hot(limit: int = Query(20, ge=1, le=50)) -> dict[str, Any]:
    try:
        return ok(await search.search_hot(limit))
    except Exception as exc:  # noqa: BLE001
        return err("upstream_error", f"热搜失败: {exc}")


@app.get("/search/suggest")
async def search_suggest(term: str = Query(..., min_length=1)) -> dict[str, Any]:
    try:
        return ok(await search.search_suggest(term))
    except Exception as exc:  # noqa: BLE001
        return err("upstream_error", f"联想失败: {exc}")


@app.get("/favorites")
async def favorites_list() -> dict[str, Any]:
    try:
        return ok(await favorites.list_favorites())
    except PermissionError as exc:
        return err("not_logged_in", str(exc))
    except Exception as exc:  # noqa: BLE001
        return err("upstream_error", f"获取收藏夹失败: {exc}")


@app.get("/favorites/{media_id}/tracks")
async def favorites_tracks(
    media_id: int,
    page: int = Query(1, ge=1),
) -> dict[str, Any]:
    try:
        return ok(await favorites.list_favorite_tracks(media_id, page))
    except PermissionError as exc:
        return err("not_logged_in", str(exc))
    except Exception as exc:  # noqa: BLE001
        return err("upstream_error", f"获取收藏夹内容失败: {exc}")


@app.get("/video/info")
async def video_info(bvid: str = Query(...)) -> dict[str, Any]:
    try:
        return ok(await media.get_video_info(bvid))
    except Exception as exc:  # noqa: BLE001
        return err("upstream_error", f"获取视频信息失败: {exc}")


@app.get("/video/playurl")
async def video_playurl(
    bvid: str = Query(...),
    cid: int | None = None,
    qn: int = 80,
) -> dict[str, Any]:
    try:
        return ok(await media.get_playurl(bvid, cid=cid, qn=qn))
    except Exception as exc:  # noqa: BLE001
        return err("upstream_error", f"获取播放地址失败: {exc}")


@app.post("/video/details")
async def video_details(body: DetailsBody) -> dict[str, Any]:
    try:
        return ok(await media.get_playable_details(body.track))
    except Exception as exc:  # noqa: BLE001
        return err("upstream_error", f"解析播放信息失败: {exc}")


@app.post("/video/download")
async def video_download(body: DownloadBody) -> dict[str, Any]:
    try:
        return ok(
            await media.download_media(
                body.bvid,
                mode=body.mode,
                qn=body.qn,
                out_dir=body.out_dir,
            )
        )
    except Exception as exc:  # noqa: BLE001
        return err("upstream_error", f"下载失败: {exc}")
