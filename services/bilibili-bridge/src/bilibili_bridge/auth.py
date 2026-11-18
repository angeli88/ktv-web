from __future__ import annotations

import asyncio
import base64
import io
import json
import os
import time
from pathlib import Path
from typing import Any

import qrcode
from bilibili_api import user
from bilibili_api.login_v2 import QrCodeLogin, QrCodeLoginChannel, QrCodeLoginEvents
from bilibili_api.utils.network import Credential

def _default_data_dir() -> Path:
    # Docker / 显式挂载优先；本地开发回退到仓库 server/data
    env = os.environ.get("BILI_DATA_DIR") or os.environ.get("KTV_DATA_DIR")
    if env:
        return Path(env).expanduser().resolve()
    try:
        return Path(__file__).resolve().parents[4] / "server" / "data"
    except IndexError:
        return Path.cwd() / "data"


DATA_DIR = _default_data_dir()
CREDENTIAL_FILE = DATA_DIR / "bilibili_credential.json"

_qr_sessions: dict[str, dict[str, Any]] = {}
_qr_lock = asyncio.Lock()


def _ensure_dir() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)


def credential_to_dict(cred: Credential) -> dict[str, Any]:
    return {
        "sessdata": getattr(cred, "sessdata", "") or "",
        "bili_jct": getattr(cred, "bili_jct", "") or "",
        "buvid3": getattr(cred, "buvid3", "") or "",
        "buvid4": getattr(cred, "buvid4", "") or "",
        "dedeuserid": getattr(cred, "dedeuserid", "") or "",
        "ac_time_value": getattr(cred, "ac_time_value", "") or "",
        "saved_at": int(time.time()),
    }


def dict_to_credential(data: dict[str, Any] | None) -> Credential | None:
    if not data:
        return None
    sessdata = str(data.get("sessdata") or "").strip()
    if not sessdata:
        return None
    return Credential(
        sessdata=sessdata,
        bili_jct=str(data.get("bili_jct") or ""),
        buvid3=str(data.get("buvid3") or ""),
        buvid4=str(data.get("buvid4") or ""),
        dedeuserid=str(data.get("dedeuserid") or ""),
        ac_time_value=str(data.get("ac_time_value") or ""),
    )


def load_saved_credential() -> Credential | None:
    try:
        if CREDENTIAL_FILE.exists():
            data = json.loads(CREDENTIAL_FILE.read_text(encoding="utf-8"))
            cred = dict_to_credential(data)
            if cred:
                return cred
        shared_file = DATA_DIR / "credentials.json"
        if shared_file.exists():
            shared = json.loads(shared_file.read_text(encoding="utf-8"))
            if isinstance(shared, dict):
                return dict_to_credential(shared.get("bilibili"))
        return None
    except (OSError, json.JSONDecodeError):
        return None


def save_credential(cred: Credential) -> dict[str, Any]:
    _ensure_dir()
    payload = credential_to_dict(cred)
    CREDENTIAL_FILE.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    _sync_shared_credentials(payload)
    return payload


def clear_credential() -> None:
    if CREDENTIAL_FILE.exists():
        CREDENTIAL_FILE.unlink()
    _sync_shared_credentials(None)


def _sync_shared_credentials(payload: dict[str, Any] | None) -> None:
    """Keep Node credentials.json.bilibili in sync with the Python sidecar."""
    _ensure_dir()
    shared_file = DATA_DIR / "credentials.json"
    shared: dict[str, Any] = {"netease": None, "qq": None, "bilibili": None}
    if shared_file.exists():
        try:
            loaded = json.loads(shared_file.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                shared.update(loaded)
        except (OSError, json.JSONDecodeError):
            pass
    shared["bilibili"] = payload
    shared_file.write_text(json.dumps(shared, ensure_ascii=False, indent=2), encoding="utf-8")


def get_credential(optional: bool = False) -> Credential | None:
    cred = load_saved_credential()
    if optional:
        return cred
    return cred


async def validate_credential(cred: Credential | None) -> bool | None:
    if not cred or not getattr(cred, "sessdata", ""):
        return False
    try:
        await user.get_self_info(cred)
        return True
    except Exception as exc:  # noqa: BLE001
        msg = str(exc).lower()
        if "network" in msg or "timeout" in msg:
            return None
        return False


def _qr_to_data_url(qr_content: str) -> str:
    img = qrcode.make(qr_content)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return f"data:image/png;base64,{b64}"


async def qr_start() -> dict[str, Any]:
    # Prefer TV HD channel to align with PiliPlus QR UX.
    login = QrCodeLogin(platform=QrCodeLoginChannel.TV)
    await login.generate_qrcode()
    qr_url = str(getattr(login, "_QrCodeLogin__qr_link", "") or "")
    auth_code = str(getattr(login, "_QrCodeLogin__qr_key", "") or int(time.time() * 1000))
    if not qr_url:
        # Fallback: render whatever picture helper exposes.
        picture = login.get_qrcode_picture()
        qr_url = str(getattr(picture, "content", None) or picture)
    async with _qr_lock:
        _qr_sessions[auth_code] = {
            "login": login,
            "created_at": time.time(),
            "expires_in": 180,
        }
    return {
        "auth_code": auth_code,
        "url": qr_url,
        "qrcode": _qr_to_data_url(qr_url),
        "expires_in": 180,
    }


async def qr_poll(auth_code: str) -> dict[str, Any]:
    async with _qr_lock:
        session = _qr_sessions.get(auth_code)
    if not session:
        return {"status": "expired", "code": 86038, "message": "二维码不存在或已过期"}

    if time.time() - session["created_at"] > session["expires_in"]:
        async with _qr_lock:
            _qr_sessions.pop(auth_code, None)
        return {"status": "expired", "code": 86038, "message": "二维码已过期"}

    login: QrCodeLogin = session["login"]
    event = await login.check_state()
    if event == QrCodeLoginEvents.DONE:
        cred = login.get_credential()
        payload = save_credential(cred)
        async with _qr_lock:
            _qr_sessions.pop(auth_code, None)
        profile = await _safe_profile(cred)
        return {
            "status": "confirmed",
            "code": 0,
            "message": "扫码成功",
            "credential": payload,
            "profile": profile,
        }
    if event == QrCodeLoginEvents.TIMEOUT:
        async with _qr_lock:
            _qr_sessions.pop(auth_code, None)
        return {"status": "expired", "code": 86038, "message": "二维码已过期"}
    if event == QrCodeLoginEvents.CONF:
        return {"status": "scanned", "code": 86090, "message": "已扫码，待确认"}
    # SCAN / others
    return {"status": "pending", "code": 86101, "message": "等待扫码"}


async def _safe_profile(cred: Credential) -> dict[str, Any] | None:
    try:
        info = await user.get_self_info(cred)
        return {
            "mid": info.get("mid"),
            "name": info.get("name") or info.get("uname"),
            "face": info.get("face"),
            "level": (info.get("level_info") or {}).get("current_level"),
        }
    except Exception:  # noqa: BLE001
        return None


async def login_status() -> dict[str, Any]:
    cred = load_saved_credential()
    if not cred:
        return {"loggedIn": False, "profile": None}
    valid = await validate_credential(cred)
    if valid is False:
        clear_credential()
        return {"loggedIn": False, "expired": True, "profile": None}
    profile = await _safe_profile(cred)
    return {
        "loggedIn": True,
        "expired": False,
        "profile": profile,
        "updatedAt": None,
    }


async def login_by_cookie(cookie: str) -> dict[str, Any]:
    jar: dict[str, str] = {}
    for part in cookie.split(";"):
        segment = part.strip()
        if not segment or "=" not in segment:
            continue
        name, value = segment.split("=", 1)
        jar[name.strip()] = value.strip()
    if "SESSDATA" not in jar:
        raise ValueError("cookie 缺少 SESSDATA")
    cred = Credential(
        sessdata=jar.get("SESSDATA", ""),
        bili_jct=jar.get("bili_jct", ""),
        buvid3=jar.get("buvid3", ""),
        buvid4=jar.get("buvid4", ""),
        dedeuserid=jar.get("DedeUserID", jar.get("dedeuserid", "")),
        ac_time_value=jar.get("ac_time_value", ""),
    )
    valid = await validate_credential(cred)
    if valid is False:
        raise ValueError("cookie 无效或已过期")
    payload = save_credential(cred)
    profile = await _safe_profile(cred)
    return {"credential": payload, "profile": profile}


async def logout() -> dict[str, Any]:
    clear_credential()
    return {"loggedIn": False}
