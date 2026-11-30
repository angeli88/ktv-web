from __future__ import annotations

import argparse
import importlib.util
import json
import sys
from pathlib import Path


def check() -> int:
    if importlib.util.find_spec("faster_whisper") is None:
        print("faster-whisper is not installed", file=sys.stderr)
        return 1
    print("faster-whisper ok")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Transcribe vocals with word timestamps")
    parser.add_argument("--input", type=Path)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--model", default="small")
    parser.add_argument("--language", default="")
    parser.add_argument("--device", default="auto")
    parser.add_argument("--compute-type", default="")
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()

    if args.check:
        return check()
    if not args.input or not args.output:
        parser.error("--input and --output are required")

    try:
        from faster_whisper import WhisperModel
    except ImportError as error:
        raise SystemExit(
            "faster-whisper 未安装；仅在使用 KTV_ALIGNER=whisper 回退时需要 "
            "pip install faster-whisper"
        ) from error

    language = args.language.lower().split("-")[0] if args.language else None
    device = args.device
    if device == "auto":
        try:
            import torch

            device = "cuda" if torch.cuda.is_available() else "mps" if torch.backends.mps.is_available() else "cpu"
        except Exception:
            device = "cpu"
    if device == "mps":
        # CTranslate2 does not currently expose an MPS backend.
        device = "cpu"
    compute_type = args.compute_type or ("float16" if device == "cuda" else "int8")
    model = WhisperModel(args.model, device=device, compute_type=compute_type)
    segments, info = model.transcribe(
        str(args.input),
        language=language,
        task="transcribe",
        beam_size=5,
        temperature=0.0,
        word_timestamps=True,
        vad_filter=False,
    )
    rows = []
    all_words = []
    for segment in segments:
        words = [
            {
                "word": word.word,
                "start": round(float(word.start), 3),
                "end": round(float(word.end), 3),
                "probability": round(float(word.probability or 0), 4),
            }
            for word in (segment.words or [])
        ]
        all_words.extend(words)
        rows.append(
            {
                "start": round(float(segment.start), 3),
                "end": round(float(segment.end), 3),
                "text": segment.text,
                "words": words,
            }
        )
    duration = max((row["end"] for row in rows), default=0.0)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(
        json.dumps(
            {
                "language": info.language,
                "languageProbability": round(float(info.language_probability or 0), 4),
                "duration": duration,
                "words": all_words,
                "segments": rows,
                "model": args.model,
                "device": device,
                "computeType": compute_type,
            },
            ensure_ascii=False,
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    print(json.dumps({"words": len(all_words), "segments": len(rows), "language": info.language}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
