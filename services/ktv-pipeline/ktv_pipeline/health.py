from __future__ import annotations

import importlib.util
import json
import os
import shutil
import subprocess
import urllib.request


def _command_ok(command: str) -> bool:
    return bool(shutil.which(command))


def _ffmpeg_ass() -> bool:
    try:
        output = subprocess.run(
            ["ffmpeg", "-hide_banner", "-filters"],
            capture_output=True,
            text=True,
            timeout=10,
            check=True,
        ).stdout
    except Exception:
        return False
    return " ass " in output


def _bili_ok() -> bool:
    base = os.environ.get("BILI_API_URL", "http://127.0.0.1:8091").rstrip("/")
    try:
        with urllib.request.urlopen(f"{base}/health", timeout=4) as response:
            return response.status == 200
    except Exception:
        return False


def health(*, include_bridge: bool = True) -> dict:
    aligner = (os.environ.get("KTV_ALIGNER") or "qwen").strip().lower()
    checks = {
        "ffmpeg": _command_ok("ffmpeg"),
        "ffprobe": _command_ok("ffprobe"),
        "assFilter": _ffmpeg_ass(),
        "qwenAligner": importlib.util.find_spec("qwen_asr") is not None,
        "fasterWhisper": importlib.util.find_spec("faster_whisper") is not None,
        "audioSeparator": importlib.util.find_spec("audio_separator") is not None,
    }
    if include_bridge:
        checks["bilibiliBridge"] = _bili_ok()
    aligner_ready = checks["qwenAligner"] if aligner in {"qwen", "qwen3", "forced"} else checks["fasterWhisper"]
    local_ready = (
        checks["ffmpeg"]
        and checks["ffprobe"]
        and checks["assFilter"]
        and checks["audioSeparator"]
        and aligner_ready
    )
    return {
        "ok": local_ready,
        "aligner": "whisper" if aligner not in {"qwen", "qwen3", "forced"} else "qwen",
        "checks": checks,
    }


if __name__ == "__main__":
    print(
        json.dumps(
            health(include_bridge=os.environ.get("KTV_HEALTH_LOCAL_ONLY") != "1"),
            ensure_ascii=False,
            indent=2,
        )
    )
