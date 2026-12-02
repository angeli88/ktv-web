from __future__ import annotations

import argparse
import json
import logging
import os
import shutil
import subprocess
import sys
import time
import traceback
from pathlib import Path

from .download import DownloadError, download_video
from .health import health
from .lyrics import LyricsError, prepare_lyrics
from .render import create_poster, probe_video, render_video
from .text import AlignmentError, align_lyric_lines, detect_language


ROOT = Path(__file__).resolve().parent.parent
STAGE_PROGRESS = {
    "download": 0.06,
    "lyrics": 0.17,
    "separate": 0.47,
    "align": 0.72,
    "render": 0.9,
    "done": 1.0,
}


class StageError(RuntimeError):
    def __init__(self, stage: str, message: str):
        super().__init__(message)
        self.stage = stage


def now_ms() -> int:
    return int(time.time() * 1000)


class JobWriter:
    def __init__(self, job_path: Path, job: dict):
        self.path = job_path
        self.job = job
        self.job["updatedAt"] = now_ms()

    def write(self) -> None:
        self.job["updatedAt"] = now_ms()
        temporary = self.path.with_suffix(".tmp")
        temporary.write_text(json.dumps(self.job, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        temporary.replace(self.path)

    def begin(self, key: str, message: str) -> None:
        self.job["status"] = "running"
        self.job["stage"] = key
        self.job["progress"] = STAGE_PROGRESS.get(key, self.job.get("progress", 0))
        self.job["message"] = message
        self.job.setdefault("startedAt", now_ms())
        for stage in self.job.setdefault("stages", []):
            if stage["key"] == key:
                stage["status"] = "running"
                stage["startedAt"] = stage.get("startedAt") or now_ms()
                stage["message"] = message
        self.write()

    def finish(self, key: str, message: str = "") -> None:
        for stage in self.job.setdefault("stages", []):
            if stage["key"] == key:
                stage["status"] = "completed"
                stage["finishedAt"] = now_ms()
                if message:
                    stage["message"] = message
                self.job["progress"] = max(
                    float(self.job.get("progress") or 0), STAGE_PROGRESS.get(key, 0)
                )
        self.write()

    def update(self, **values) -> None:
        self.job.update(values)
        self.write()

    def fail(self, stage: str, message: str) -> None:
        self.job["status"] = "failed"
        self.job["stage"] = stage
        self.job["message"] = message
        self.job["finishedAt"] = now_ms()
        self.job["error"] = {
            "code": f"{stage}_failed",
            "message": message,
        }
        for item in self.job.setdefault("stages", []):
            if item["key"] == stage:
                item["status"] = "failed"
                item["finishedAt"] = now_ms()
                item["message"] = message
        self.write()


def run_logged(command: list[str], *, log_path: Path, timeout: int) -> None:
    logging.info("run: %s", " ".join(command))
    with log_path.open("a", encoding="utf-8") as log:
        process = subprocess.run(
            command,
            stdout=log,
            stderr=subprocess.STDOUT,
            timeout=timeout,
            check=False,
        )
    if process.returncode != 0:
        tail = ""
        try:
            tail = "\n".join(log_path.read_text(encoding="utf-8", errors="replace").splitlines()[-18:])
        except OSError:
            pass
        raise RuntimeError(tail or f"命令退出码 {process.returncode}")


def extract_audio(source: Path, output: Path) -> None:
    subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-nostdin",
            "-y",
            "-i",
            str(source),
            "-vn",
            "-ac",
            "2",
            "-ar",
            "44100",
            "-c:a",
            "pcm_s16le",
            str(output),
        ],
        check=True,
    )


def prepare_asr_audio(vocals: Path, output: Path) -> None:
    subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-nostdin",
            "-y",
            "-i",
            str(vocals),
            "-ac",
            "1",
            "-ar",
            "16000",
            "-c:a",
            "pcm_s16le",
            str(output),
        ],
        check=True,
    )


def transcribe(vocals: Path, output: Path, language: str, log_path: Path) -> dict:
    python = os.environ.get("KTV_ASR_PYTHON") or sys.executable
    command = [
        python,
        str(ROOT / "asr_runner.py"),
        "--input",
        str(vocals),
        "--output",
        str(output),
        "--model",
        os.environ.get("KTV_WHISPER_MODEL", "small"),
        "--device",
        os.environ.get("KTV_ASR_DEVICE", "auto"),
    ]
    if language:
        command.extend(["--language", language])
    run_logged(command, log_path=log_path, timeout=60 * 60)
    try:
        return json.loads(output.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise RuntimeError(f"ASR 输出无法读取：{error}") from error


def qwen_align(vocals: Path, lines: list[str], language: str, output: Path, log_path: Path) -> dict:
    python = os.environ.get("KTV_QWEN_PYTHON") or sys.executable
    lyrics_path = output.with_name("align-lyrics.json")
    lyrics_path.write_text(
        json.dumps({"lines": lines}, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    command = [
        python,
        str(ROOT / "qwen_aligner.py"),
        "--input",
        str(vocals),
        "--lyrics",
        str(lyrics_path),
        "--output",
        str(output),
        "--language",
        language,
    ]
    if os.environ.get("KTV_QWEN_MODEL"):
        command.extend(["--model", os.environ["KTV_QWEN_MODEL"]])
    if os.environ.get("KTV_QWEN_DEVICE"):
        command.extend(["--device", os.environ["KTV_QWEN_DEVICE"]])
    if os.environ.get("KTV_QWEN_DTYPE"):
        command.extend(["--dtype", os.environ["KTV_QWEN_DTYPE"]])
    run_logged(command, log_path=log_path, timeout=4 * 60 * 60)
    try:
        return json.loads(output.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise RuntimeError(f"Qwen 对齐输出无法读取：{error}") from error


def separate_audio(source_audio: Path, output_dir: Path, log_path: Path) -> tuple[Path, Path]:
    python = os.environ.get("KTV_SEPARATOR_PYTHON") or sys.executable
    output_dir.mkdir(parents=True, exist_ok=True)
    command = [
        python,
        str(ROOT / "separator_runner.py"),
        "--input",
        str(source_audio),
        "--output",
        str(output_dir),
        "--model",
        os.environ.get("KTV_SEPARATOR_MODEL", "UVR-MDX-NET-Inst_HQ_3.onnx"),
    ]
    run_logged(command, log_path=log_path, timeout=90 * 60)
    vocals = output_dir / "vocals.wav"
    accompaniment = output_dir / "accompaniment.wav"
    if not vocals.is_file() or not accompaniment.is_file():
        raise RuntimeError("分离完成但缺少 vocals.wav 或 accompaniment.wav")
    return vocals, accompaniment


def _friendly_error(stage: str, error: Exception) -> str:
    if isinstance(error, (DownloadError, LyricsError, AlignmentError)):
        return str(error)
    if isinstance(error, subprocess.TimeoutExpired):
        return f"{stage} 超时，请检查模型是否仍在下载或降低模型规模"
    message = str(error).strip()
    if len(message) > 900:
        message = message[-900:]
    return message or f"{stage} 失败"


def alignment_warnings(cues: dict, duration: float, alignment: dict) -> list[str]:
    warnings: list[str] = []
    units = [unit for line in cues.get("lines", []) for unit in line.get("units", [])]
    if not units:
        return ["没有可渲染的逐字时间"]
    total = len(units)
    corrections = int(alignment.get("timestampCorrections") or 0)
    if corrections > max(3, total * 0.02):
        warnings.append(f"Qwen 修正了 {corrections} 个异常时间戳，建议核对歌词版本")
    collapsed = sum(1 for unit in units if unit.get("end", 0) - unit.get("start", 0) < 0.03)
    if collapsed > max(2, total * 0.08):
        warnings.append("较多字词时间过短，歌词可能与该视频演唱版本不一致")
    lines = cues.get("lines") or []
    if duration > 60 and lines and float(lines[-1].get("end", 0)) < duration - 60:
        warnings.append("歌词结束时间明显早于视频结尾，请确认歌词是否完整")
    raw_end = max(
        (float(word.get("end") or 0) for word in alignment.get("words") or []),
        default=0.0,
    )
    if raw_end > duration + 2:
        warnings.append("Qwen 时间轴超出视频结尾，尾部歌词已按剩余时长回填，请核对歌词版本")
    return warnings


def run_job(job_path: Path) -> int:
    job_path = job_path.resolve()
    job_dir = job_path.parent
    work = job_dir / "work"
    output = job_dir / "output"
    work.mkdir(parents=True, exist_ok=True)
    output.mkdir(parents=True, exist_ok=True)
    logging.basicConfig(
        filename=job_dir / "pipeline.log",
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(message)s",
        force=True,
    )
    job = json.loads(job_path.read_text(encoding="utf-8"))
    writer = JobWriter(job_path, job)
    writer.update(status="running", startedAt=job.get("startedAt") or now_ms())
    request = job.get("request") or {}
    import_only = str(job.get("mode") or "").strip().lower() == "import"
    local_source = str(job.get("sourceKind") or "").strip().lower() == "local"

    try:
        if local_source:
            writer.begin("download", "正在读取本地曲库视频…")
            source_path = str(job.get("sourcePath") or "").strip()
            if not source_path:
                raise StageError("download", "本地曲库视频路径缺失，请重新选择视频提交")
            media = download_video(
                str(job.get("url") or ""),
                work / "download",
                local_path=source_path,
            )
        else:
            writer.begin("download", "正在解析并下载视频…")
            media = download_video(str(job["url"]), work / "download")
        metadata = probe_video(media["source"])
        info = {
            "title": str(request.get("title") or media.get("title") or "KTV"),
            "artist": str(request.get("artist") or ("" if import_only else media.get("artist")) or ""),
            "cover": media.get("cover"),
            "provider": media.get("provider"),
            "providerId": media.get("providerId"),
            "duration": metadata["duration"],
        }
        if not import_only and metadata["duration"] > float(os.environ.get("KTV_MAX_DURATION", "900")):
            raise StageError("download", "视频超过 15 分钟，暂不处理")
        writer.update(song=info)
        source_label = "本地曲库" if local_source else ""
        size_label = f"{metadata['width']}×{metadata['height']} · {metadata['duration']:.1f}s"
        writer.finish("download", f"{source_label} · {size_label}".strip(" ·"))

        if import_only:
            target = output / "source.mp4"
            shutil.copy2(media["source"], target)
            writer.update(
                status="completed",
                stage="done",
                progress=1,
                message="原视频已下载，正在加入本地曲库",
                finishedAt=now_ms(),
                artifacts={"video": "output/source.mp4"},
                error=None,
            )
            return 0

        writer.begin("lyrics", "正在准备歌词…")
        lyrics = prepare_lyrics(
            title=info["title"],
            artist=info["artist"],
            duration=metadata["duration"],
            raw=request.get("lyrics"),
            output=output / "lyrics.txt",
        )
        language = str(request.get("language") or "auto").lower()
        if language in {"", "auto"}:
            language = detect_language("\n".join(lyrics["lines"]))
        writer.update(lyrics=lyrics, language=language)
        writer.finish("lyrics", f"{len(lyrics['lines'])} 行 · {lyrics['provider']}")

        writer.begin("separate", "正在分离主唱与伴奏…")
        source_audio = work / "source.wav"
        extract_audio(media["source"], source_audio)
        vocals, accompaniment = separate_audio(source_audio, work / "stems", job_dir / "pipeline.log")
        writer.finish("separate", "已生成主唱与伴奏")

        aligner = (os.environ.get("KTV_ALIGNER") or "qwen").strip().lower()
        if aligner in {"qwen", "qwen3", "forced"}:
            writer.begin("align", "正在用 Qwen3-ForcedAligner 对齐逐字时间轴…")
        else:
            writer.begin("align", "正在识别人声并生成逐字时间轴…")
        asr_audio = work / "vocals-16k.wav"
        prepare_asr_audio(vocals, asr_audio)
        if aligner in {"qwen", "qwen3", "forced"}:
            alignment = qwen_align(
                asr_audio,
                lyrics["lines"],
                language,
                output / "qwen-align.json",
                job_dir / "pipeline.log",
            )
            words = alignment.get("words") or []
            timing_source = "qwen"
            aligner_info = {
                "engine": "qwen3-forced-aligner-0.6b",
                "model": alignment.get("model"),
                "device": alignment.get("device"),
                "segmented": bool(alignment.get("segmented")),
                "timestampCorrections": alignment.get("timestampCorrections", 0),
            }
        else:
            asr = transcribe(asr_audio, output / "asr.json", language, job_dir / "pipeline.log")
            alignment = asr
            words = asr.get("words") or []
            timing_source = "asr"
            aligner_info = {
                "engine": "faster-whisper",
                "model": os.environ.get("KTV_WHISPER_MODEL", "small"),
                "device": asr.get("device"),
                "segmented": False,
            }
        cues = align_lyric_lines(
            lyrics["lines"],
            words,
            duration=metadata["duration"],
            language=language,
            min_coverage=float(os.environ.get("KTV_MIN_LYRIC_COVERAGE", "0.45")),
            source=timing_source,
        )
        (output / "cues.json").write_text(
            json.dumps(cues, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        warnings = alignment_warnings(cues, metadata["duration"], alignment)
        writer.update(
            quality={
                "coverage": cues["coverage"],
                "fallbackLines": cues["fallbackLines"],
                "fallbackRuns": cues["fallbackRuns"],
                "aligner": aligner_info,
                "warnings": warnings,
            }
        )
        aligner_label = "Qwen" if timing_source == "qwen" else "Whisper"
        writer.finish("align", f"{aligner_label} · 匹配度 {cues['coverage']:.0%}")

        writer.begin("render", "正在渲染逐字 KTV 视频…")
        render_audio = source_audio
        if (os.environ.get("KTV_RENDER_AUDIO") or "original").strip().lower() in {
            "accompaniment",
            "instrumental",
            "karaoke",
        }:
            render_audio = accompaniment
        result = render_video(
            media["source"],
            render_audio,
            cues,
            info,
            output / "ktv.mp4",
            ass_path=output / "karaoke.ass",
        )
        poster = create_poster(result["video"], output / "poster.jpg")
        writer.finish("render", "逐字字幕与音轨已封装")
        writer.update(
            status="completed",
            stage="done",
            progress=1,
            message="KTV 视频已生成",
            finishedAt=now_ms(),
            artifacts={
                "video": "output/ktv.mp4",
                "subtitles": "output/karaoke.ass",
                "cues": "output/cues.json",
                "lyrics": "output/lyrics.txt",
                "poster": "output/poster.jpg" if poster else None,
                "vocals": "work/stems/vocals.wav",
                "accompaniment": "work/stems/accompaniment.wav",
            },
            error=None,
        )
        shutil.rmtree(work / "download", ignore_errors=True)
        return 0
    except Exception as error:
        stage = getattr(error, "stage", None) or writer.job.get("stage") or "processing"
        message = _friendly_error(str(stage), error)
        logging.error("job failed at %s: %s", stage, message)
        logging.error(traceback.format_exc())
        writer.fail(str(stage), message)
        return 1


def main() -> int:
    parser = argparse.ArgumentParser(description="Render a Bilibili/YouTube video into KTV")
    parser.add_argument("--job", type=Path)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    if args.check:
        report = health(include_bridge=os.environ.get("KTV_HEALTH_LOCAL_ONLY") != "1")
        print(json.dumps(report, ensure_ascii=False, indent=2))
        return 0 if report["ok"] else 1
    if not args.job:
        parser.error("--job is required")
    return run_job(args.job)


if __name__ == "__main__":
    raise SystemExit(main())
