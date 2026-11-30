from __future__ import annotations

import argparse
import importlib.util
import json
import math
import os
import sys
import unicodedata
from pathlib import Path


LANGUAGE_NAMES = {
    "zh": "Chinese",
    "zh-cn": "Chinese",
    "yue": "Cantonese",
    "ja": "Japanese",
    "ko": "Korean",
    "en": "English",
    "fr": "French",
    "de": "German",
    "it": "Italian",
    "pt": "Portuguese",
    "ru": "Russian",
    "es": "Spanish",
}


def check() -> int:
    if importlib.util.find_spec("qwen_asr") is None:
        print("qwen-asr is not installed", file=sys.stderr)
        return 1
    print("qwen-asr ok")
    return 0


def language_name(value: str) -> str:
    key = (value or "zh").strip().lower().split("-")[0]
    return LANGUAGE_NAMES.get(key, "Chinese")


def choose_device(value: str) -> str:
    import torch

    if value and value != "auto":
        return value
    if torch.cuda.is_available():
        return "cuda:0"
    # The Qwen SDK is not validated on MPS; CPU is slower but predictable.
    return "cpu"


def choose_dtype(value: str, device: str):
    import torch

    if value and value != "auto":
        mapping = {"float32": torch.float32, "float16": torch.float16, "bfloat16": torch.bfloat16}
        if value not in mapping:
            raise ValueError(f"不支持的 KTV_QWEN_DTYPE：{value}")
        return mapping[value]
    if device.startswith("cuda"):
        return torch.bfloat16
    if device == "mps":
        return torch.float16
    return torch.float32


def load_audio(path: Path, target_rate: int = 16000):
    import numpy as np
    import soundfile as sf

    wave, rate = sf.read(str(path), dtype="float32", always_2d=True)
    wave = wave.mean(axis=1)
    if rate != target_rate:
        from scipy.signal import resample_poly

        divisor = math.gcd(rate, target_rate)
        wave = resample_poly(wave, target_rate // divisor, rate // divisor)
    return np.ascontiguousarray(wave, dtype=np.float32), target_rate


def model_kwargs(model_path: str) -> dict:
    local = Path(model_path).expanduser()
    if local.is_dir() or os.environ.get("KTV_QWEN_LOCAL_ONLY") == "1":
        return {"local_files_only": True}
    return {}


def _item_dict(item, offset: float) -> dict:
    start = max(0.0, float(item.start_time) + offset)
    end = max(start + 0.012, float(item.end_time) + offset)
    return {"word": str(item.text), "start": round(start, 3), "end": round(end, 3)}


def _align_window(model, wave, rate: int, text: str, language: str, offset: float, duration: float) -> list[dict]:
    start = max(0.0, offset)
    stop = min(duration, start + len(wave) / rate)
    begin_index = max(0, int(round(start * rate)))
    end_index = min(len(wave), begin_index + int(round((stop - start) * rate)))
    if end_index - begin_index < rate // 4:
        return []
    prediction = model.align(
        audio=(wave[begin_index:end_index], rate),
        text=text,
        language=language,
    )[0]
    return [_item_dict(item, start) for item in prediction if str(item.text).strip()]


def _line_weights(lines: list[str]) -> list[int]:
    try:
        from ktv_pipeline.text import tokenize_line

        return [max(1, len(tokenize_line(line))) for line in lines]
    except Exception:
        return [max(1, len(line)) for line in lines]


def encode_timestamp(text: str, language: str) -> tuple[list[str], str]:
    """Use the same display units as the renderer, independent of SDK tokenization."""
    def alignable(value: str) -> str:
        return "".join(
            char
            for char in value
            if unicodedata.category(char)[0] in {"L", "N"}
            or unicodedata.category(char).startswith("M")
        )

    try:
        from ktv_pipeline.text import tokenize_line

        words = [
            alignable(unit.text)
            for line in text.split("\n")
            for unit in tokenize_line(line)
            if alignable(unit.text)
        ]
    except Exception:
        words = [alignable(char) for char in text if alignable(char)]
    if not words:
        words = [text]
    prompt = (
        "<|audio_start|><|audio_pad|><|audio_end|>"
        + "<timestamp><timestamp>".join(words)
        + "<timestamp><timestamp>"
    )
    return words, prompt


def align_lines(model, wave, rate: int, lines: list[str], language: str) -> tuple[list[dict], list[dict]]:
    duration = len(wave) / rate
    single_limit = float(os.environ.get("KTV_QWEN_SINGLE_PASS", "300"))
    words: list[dict] = []
    chunks: list[dict] = []

    if duration <= single_limit:
        words = _align_window(model, wave, rate, "\n".join(lines), language, 0.0, duration)
        chunks.append({"start": 0.0, "end": round(duration, 3), "lines": [1, len(lines)]})
        return words, chunks

    weights = _line_weights(lines)
    index = 0
    cursor = 0.0
    while index < len(lines):
        remaining_lines = lines[index:]
        remaining_weight = sum(weights[index:]) or len(remaining_lines)
        remaining_duration = max(1.0, duration - cursor)
        target_seconds = min(180.0, remaining_duration)
        target_weight = remaining_weight * min(1.0, target_seconds / remaining_duration)
        take = 0
        accumulated = 0
        while index + take < len(lines) and accumulated < target_weight:
            accumulated += weights[index + take]
            take += 1
        take = max(1, take)
        window_start = max(0.0, cursor - 1.5)
        window_end = min(duration, max(cursor + target_seconds + 45.0, window_start + 60.0))
        chunk_words = _align_window(
            model,
            wave,
            rate,
            "\n".join(lines[index : index + take]),
            language,
            window_start,
            window_end,
        )
        if not chunk_words:
            raise RuntimeError(f"Qwen 未返回第 {index + 1} 行起的对齐时间")
        words.extend(chunk_words)
        last_end = max(word["end"] for word in chunk_words)
        chunks.append(
            {
                "start": round(window_start, 3),
                "end": round(last_end, 3),
                "lines": [index + 1, index + take],
            }
        )
        cursor = max(cursor, last_end - 0.25)
        index += take
    return words, chunks


def enforce_monotonic(words: list[dict]) -> int:
    corrected = 0
    previous_end = 0.0
    for word in words:
        if word["start"] < previous_end - 0.001:
            word["start"] = previous_end
            corrected += 1
        if word["end"] <= word["start"]:
            word["end"] = word["start"] + 0.012
            corrected += 1
        previous_end = word["end"]
    return corrected


def main() -> int:
    parser = argparse.ArgumentParser(description="Align lyrics with Qwen3-ForcedAligner")
    parser.add_argument("--input", type=Path)
    parser.add_argument("--lyrics", type=Path)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--language", default="zh")
    parser.add_argument("--model", default=os.environ.get("KTV_QWEN_MODEL", "Qwen/Qwen3-ForcedAligner-0.6B"))
    parser.add_argument("--device", default=os.environ.get("KTV_QWEN_DEVICE", "auto"))
    parser.add_argument("--dtype", default=os.environ.get("KTV_QWEN_DTYPE", "auto"))
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    if args.check:
        return check()
    if not args.input or not args.lyrics or not args.output:
        parser.error("--input, --lyrics and --output are required")

    try:
        import torch
        from qwen_asr import Qwen3ForcedAligner
    except ImportError as error:
        raise SystemExit("qwen-asr 未安装，请先运行 npm run ktv:setup") from error

    payload = json.loads(args.lyrics.read_text(encoding="utf-8"))
    lines = [str(line) for line in payload.get("lines", []) if str(line).strip()]
    if not lines:
        raise SystemExit("歌词为空，无法对齐")

    device = choose_device(args.device)
    dtype = choose_dtype(args.dtype, device)
    threads = max(1, int(os.environ.get("KTV_QWEN_THREADS", "4")))
    torch.set_num_threads(threads)
    torch.set_grad_enabled(False)
    model_path = str(Path(args.model).expanduser())
    model = Qwen3ForcedAligner.from_pretrained(
        model_path,
        dtype=dtype,
        device_map=device,
        attn_implementation="sdpa",
        **model_kwargs(model_path),
    )
    # Keep the raw prediction; anomalous timestamps are corrected and reported below.
    model.aligner_processor.fix_timestamp = lambda times: times.tolist()
    model.aligner_processor.encode_timestamp = encode_timestamp

    wave, rate = load_audio(args.input)
    language = language_name(args.language)
    words, chunks = align_lines(model, wave, rate, lines, language)
    if not words:
        raise SystemExit("Qwen 没有返回任何逐字时间")
    corrected = enforce_monotonic(words)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(
        json.dumps(
            {
                "aligner": "qwen3-forced-aligner-0.6b",
                "model": model_path,
                "language": language,
                "device": device,
                "dtype": str(dtype).replace("torch.", ""),
                "duration": round(len(wave) / rate, 3),
                "segmented": len(chunks) > 1,
                "chunks": chunks,
                "timestampCorrections": corrected,
                "words": words,
            },
            ensure_ascii=False,
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    print(json.dumps({"words": len(words), "segmented": len(chunks) > 1}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
