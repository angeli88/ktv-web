from __future__ import annotations

from typing import Any


SCHEMA_VERSION = "1"


def ok(data: Any = None) -> dict[str, Any]:
    return {"ok": True, "schema_version": SCHEMA_VERSION, "data": data}


def err(code: str, message: str, *, data: Any = None) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "ok": False,
        "schema_version": SCHEMA_VERSION,
        "error": {"code": code, "message": message},
    }
    if data is not None:
        payload["data"] = data
    return payload
