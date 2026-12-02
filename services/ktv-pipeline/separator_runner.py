from __future__ import annotations

import argparse
import importlib.util
import json
import os
import shutil
import sys
from pathlib import Path


def check() -> int:
    if importlib.util.find_spec("audio_separator") is None:
        print("audio-separator is not installed", file=sys.stderr)
        return 1
    print("audio-separator ok")
    return 0


def move_output(source: Path, target: Path) -> None:
    if source.resolve() != target.resolve():
        shutil.move(str(source), str(target))


def main() -> int:
    parser = argparse.ArgumentParser(description="Separate vocals and instrumental")
    parser.add_argument("--input", type=Path)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--model", default="UVR-MDX-NET-Inst_HQ_3.onnx")
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    if args.check:
        return check()
    if not args.input or not args.output:
        parser.error("--input and --output are required")
    try:
        from audio_separator.separator import Separator
    except ImportError as error:
        raise SystemExit(
            "audio-separator 未安装，请先运行 npm run ktv:setup"
        ) from error

    args.output.mkdir(parents=True, exist_ok=True)
    model_dir = os.environ.get("AUDIO_SEPARATOR_MODEL_DIR")
    if model_dir:
        Path(model_dir).mkdir(parents=True, exist_ok=True)
    separator = Separator(output_format="WAV", output_dir=str(args.output))
    separator.load_model(model_filename=args.model)
    outputs = separator.separate(str(args.input))
    vocals = next((name for name in outputs if "vocal" in name.lower()), None)
    instrumental = next(
        (name for name in outputs if any(word in name.lower() for word in ("instrumental", "music", "accompaniment"))),
        None,
    )
    if not vocals or not instrumental:
        raise RuntimeError(f"分离器输出缺少声部：{outputs}")
    vocals_path = Path(vocals)
    instrumental_path = Path(instrumental)
    if not vocals_path.is_absolute():
        vocals_path = args.output / vocals_path
    if not instrumental_path.is_absolute():
        instrumental_path = args.output / instrumental_path
    move_output(vocals_path, args.output / "vocals.wav")
    move_output(instrumental_path, args.output / "accompaniment.wav")
    print(json.dumps({"vocals": "vocals.wav", "accompaniment": "accompaniment.wav", "model": args.model}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
