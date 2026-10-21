"""Bilibili bridge service for ktv-web."""

from __future__ import annotations

import os


def main() -> None:
    import uvicorn

    uvicorn.run(
        "bilibili_bridge.app:app",
        host="0.0.0.0",
        port=int(os.environ.get("PORT") or "8091"),
        reload=False,
    )
