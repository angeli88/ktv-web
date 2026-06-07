#!/usr/bin/env python3
"""QRC 歌词解密 CLI（仅依赖 algorithms/tripledes，供 Docker 等无 uv 环境使用）."""

import os
import sys
import zlib


def _algorithms_dir() -> str:
    root = os.environ.get("QQ_PYTHONPATH", os.path.join(os.path.dirname(__file__), "..", "qqmusic_api"))
    return os.path.join(root, "qqmusic_api", "algorithms")


def qrc_decrypt(encrypted_qrc: str) -> str:
    if not encrypted_qrc:
        return ""
    encrypted_bytes = bytes.fromhex(encrypted_qrc)

    algo_dir = _algorithms_dir()
    if algo_dir not in sys.path:
        sys.path.insert(0, algo_dir)
    from tripledes import DECRYPT, tripledes_crypt, tripledes_key_setup

    key = b"!@#)(*$%123ZXC!@!@#)(NHL"
    schedule = tripledes_key_setup(key, DECRYPT)
    chunks = [
        tripledes_crypt(bytearray(encrypted_bytes[i : i + 8]), schedule)
        for i in range(0, len(encrypted_bytes), 8)
    ]
    return zlib.decompress(b"".join(chunks)).decode("utf-8")


if __name__ == "__main__":
    print(qrc_decrypt(sys.argv[1]), end="")
