from __future__ import annotations

import os
import sys
import zlib
from pathlib import Path


_QRC_KEY = b"!@#)(*$%123ZXC!@!@#)(NHL"


def _load_tripledes():
    root = Path(__file__).resolve()
    candidates = []
    configured = os.environ.get("QQ_PYTHONPATH")
    if configured:
        base = Path(configured).expanduser()
        candidates.extend([base / "qqmusic_api" / "algorithms", base / "algorithms"])
    candidates.extend(
        [
            root.parents[2] / "QQMusicApi" / "qqmusic_api" / "algorithms",
            root.parents[3] / "qqmusic_api" / "qqmusic_api" / "algorithms",
        ]
    )
    for directory in candidates:
        if not (directory / "tripledes.py").is_file():
            continue
        if str(directory) not in sys.path:
            sys.path.insert(0, str(directory))
        from tripledes import DECRYPT, tripledes_crypt, tripledes_key_setup

        return DECRYPT, tripledes_crypt, tripledes_key_setup
    raise RuntimeError(
        "找不到 QQ 音乐 QRC 解密模块；请设置 QQ_PYTHONPATH 指向 services/QQMusicApi"
    )


def decrypt_qq_qrc(value: str) -> str:
    if not value:
        return ""
    stripped = value.strip()
    if stripped.startswith("[") or stripped.startswith("<?xml"):
        return value

    decrypt, crypt, key_setup = _load_tripledes()
    encrypted = bytes.fromhex(stripped)
    schedule = key_setup(_QRC_KEY, decrypt)
    chunks = [
        crypt(bytearray(encrypted[index : index + 8]), schedule)
        for index in range(0, len(encrypted), 8)
    ]
    return zlib.decompress(b"".join(chunks)).decode("utf-8")
