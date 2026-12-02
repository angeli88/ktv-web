from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path


BVID_RE = re.compile(r"\bBV[0-9A-Za-z]{10}\b")
USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"
)
BILI_BASE = (os.environ.get("BILI_API_URL") or "http://127.0.0.1:8091").rstrip("/")


class DownloadError(RuntimeError):
    pass


def _request(url: str, *, headers: dict | None = None, timeout: float = 30) -> urllib.request.Request:
    merged = {"User-Agent": USER_AGENT}
    if headers:
        merged.update(headers)
    return urllib.request.Request(url, headers=merged)


def resolve_bvid(url: str) -> str | None:
    match = BVID_RE.search(url or "")
    if match:
        return match.group(0)
    if "b23.tv" not in (url or ""):
        return None
    try:
        with urllib.request.urlopen(_request(url), timeout=20) as response:
            final_url = response.geturl()
    except (urllib.error.URLError, OSError, ValueError):
        return None
    match = BVID_RE.search(final_url)
    return match.group(0) if match else None


def _bili_get(path: str, params: dict | None = None) -> dict:
    url = f"{BILI_BASE}{path}"
    if params:
        url += "?" + urllib.parse.urlencode(params)
    try:
        with urllib.request.urlopen(_request(url), timeout=40) as response:
            payload = json.loads(response.read().decode("utf-8"))
    except Exception as error:
        raise DownloadError(
            f"Bilibili 解析服务不可用（{BILI_BASE}）：{error}"
        ) from error
    if not payload.get("ok"):
        detail = payload.get("error") or {}
        raise DownloadError(detail.get("message") or detail.get("code") or "Bilibili 解析失败")
    return payload.get("data") or {}


def _download_file(url: str, output: Path, *, referer: str) -> None:
    output.parent.mkdir(parents=True, exist_ok=True)
    temporary = output.with_suffix(output.suffix + ".part")
    request = _request(url, headers={"Referer": referer})
    try:
        with urllib.request.urlopen(request, timeout=180) as response, temporary.open("wb") as stream:
            while True:
                chunk = response.read(1024 * 512)
                if not chunk:
                    break
                stream.write(chunk)
        if temporary.stat().st_size < 4096:
            raise DownloadError("下载内容过小，可能不是有效媒体")
        temporary.replace(output)
    except Exception:
        temporary.unlink(missing_ok=True)
        raise


def _ffmpeg(*args: str) -> None:
    subprocess.run(["ffmpeg", "-v", "error", "-nostdin", "-y", *args], check=True)


def _merge_streams(video: Path, audio: Path | None, output: Path) -> None:
    if audio is None:
        _ffmpeg("-i", str(video), "-c", "copy", "-movflags", "+faststart", str(output))
        return
    try:
        _ffmpeg(
            "-i",
            str(video),
            "-i",
            str(audio),
            "-map",
            "0:v:0",
            "-map",
            "1:a:0",
            "-c",
            "copy",
            "-movflags",
            "+faststart",
            str(output),
        )
    except subprocess.CalledProcessError:
        _ffmpeg(
            "-i",
            str(video),
            "-i",
            str(audio),
            "-map",
            "0:v:0",
            "-map",
            "1:a:0",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "19",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-movflags",
            "+faststart",
            str(output),
        )


def stage_local_video(source_path: str, work: Path) -> dict:
    source = Path(str(source_path or "")).expanduser()
    if not source.is_file():
        raise DownloadError(f"本地曲库视频不存在或不可读：{source_path or '未提供路径'}")
    work.mkdir(parents=True, exist_ok=True)
    target = work / "source.mp4"
    try:
        shutil.copy2(source, target)
    except OSError as error:
        raise DownloadError(f"读取本地曲库视频失败：{error}") from error
    if not target.is_file() or target.stat().st_size < 4096:
        raise DownloadError("本地曲库视频为空或不是有效媒体")
    return {
        "source": target,
        "title": source.stem,
        "artist": "",
        "cover": None,
        "duration": 0,
        "provider": "local",
        "providerId": source.name,
    }


def download_bilibili(bvid: str, work: Path) -> dict:
    info = _bili_get("/video/info", {"bvid": bvid})
    play = _bili_get(
        "/video/playurl",
        {"bvid": bvid, "cid": info.get("cid") or "", "qn": "80"},
    )
    selected = play.get("selected") or {}
    video_url = selected.get("videoUrl")
    audio_url = selected.get("audioUrl")
    durl = play.get("durl") or {}
    if not video_url:
        video_url = durl.get("url")
    if not audio_url:
        audio_url = durl.get("url")
    if not video_url:
        raise DownloadError("Bilibili 没有返回可下载的视频流")

    work.mkdir(parents=True, exist_ok=True)
    video_path = work / "video.m4s"
    _download_file(video_url, video_path, referer="https://www.bilibili.com/")
    audio_path = None
    if audio_url and audio_url != video_url:
        audio_path = work / "audio.m4a"
        _download_file(audio_url, audio_path, referer="https://www.bilibili.com/")

    source = work / "source.mp4"
    _merge_streams(video_path, audio_path, source)
    duration = float(info.get("duration") or 0)
    if duration <= 0:
        duration = float(play.get("duration") or 0) / 1000
    return {
        "source": source,
        "title": str(info.get("title") or bvid),
        "artist": str(info.get("artist") or ""),
        "cover": info.get("cover"),
        "duration": duration,
        "provider": "bilibili",
        "providerId": bvid,
    }


def download_ytdlp(url: str, work: Path) -> dict:
    command = shutil.which(os.environ.get("KTV_YTDLP", "yt-dlp"))
    if not command:
        raise DownloadError(
            "当前只内置 B 站下载；其他视频来源需要安装 yt-dlp，或设置 KTV_YTDLP"
        )
    work.mkdir(parents=True, exist_ok=True)
    template = str(work / "source.%(ext)s")
    result = subprocess.run(
        [
            command,
            "--no-playlist",
            "--write-info-json",
            "--merge-output-format",
            "mp4",
            "-f",
            "bv*+ba/b",
            "-o",
            template,
            url,
        ],
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        detail = (result.stderr or result.stdout or "").strip().splitlines()
        raise DownloadError(f"yt-dlp 下载失败：{detail[-1] if detail else '未知错误'}")
    candidates = [path for path in work.glob("source.*") if path.suffix.lower() in {".mp4", ".mkv", ".webm"}]
    if not candidates:
        raise DownloadError("yt-dlp 未生成视频文件")
    source = candidates[0]
    info_path = next(iter(work.glob("source.info.json")), None)
    info = {}
    if info_path and info_path.is_file():
        try:
            info = json.loads(info_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            info = {}
    return {
        "source": source,
        "title": str(info.get("title") or source.stem),
        "artist": str(info.get("uploader") or info.get("channel") or ""),
        "cover": info.get("thumbnail"),
        "duration": float(info.get("duration") or 0),
        "provider": str(info.get("extractor_key") or "yt-dlp").lower(),
        "providerId": info.get("id"),
    }


def download_video(url: str, work: Path, *, local_path: str | None = None) -> dict:
    if local_path:
        return stage_local_video(local_path, work)
    bvid = resolve_bvid(url)
    if bvid:
        return download_bilibili(bvid, work)
    return download_ytdlp(url, work)
