from __future__ import annotations

import functools
import json
import os
import re
import shutil
import subprocess
from pathlib import Path


def ass_time(seconds: float) -> str:
    total = max(0, int(round(float(seconds) * 100)))
    hours, remainder = divmod(total, 360_000)
    minutes, remainder = divmod(remainder, 6_000)
    whole_seconds, centiseconds = divmod(remainder, 100)
    return f"{hours}:{minutes:02d}:{whole_seconds:02d}.{centiseconds:02d}"


def _escape_text(text: str) -> str:
    return (
        text.replace("\\", "\\\\")
        .replace("{", "\\{")
        .replace("}", "\\}")
        .replace("\r", "")
        .replace("\n", "\\N")
    )


def _style_colour(value: str, alpha: int = 0) -> str:
    value = value.lstrip("#")
    red, green, blue = value[0:2], value[2:4], value[4:6]
    return f"&H{alpha:02X}{blue}{green}{red}"


def _font_name() -> str:
    return os.environ.get("KTV_FONT_NAME", "PingFang SC")


def _sung_colour() -> str:
    value = os.environ.get("KTV_LYRIC_SUNG_COLOR", "#0038FF").strip()
    if re.fullmatch(r"#[0-9A-Fa-f]{6}", value):
        return value.upper()
    return "#0038FF"


@functools.lru_cache(maxsize=16)
def _resolve_font(
    font_name: str, bold: bool, configured_file: str, configured_index: str
) -> tuple[str, int] | None:
    if configured_file:
        path = Path(configured_file).expanduser()
        try:
            index = int(configured_index or "0")
        except ValueError:
            index = 0
        if path.is_file():
            return str(path), max(0, index)

    fc_match = shutil.which("fc-match")
    if not fc_match:
        return None
    pattern = f"{font_name}:weight=bold" if bold else font_name
    try:
        result = subprocess.run(
            [fc_match, "-f", "%{file}\t%{index}\n", pattern],
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    for row in result.stdout.splitlines():
        if "\t" not in row:
            continue
        path_text, index_text = row.rsplit("\t", 1)
        path = Path(path_text)
        if not path.is_file():
            continue
        try:
            return str(path), max(0, int(index_text or "0"))
        except ValueError:
            return str(path), 0
    return None


class _TextMeasurer:
    """Approximate libass text width so the active clip ends on the right glyph."""

    def __init__(self, font_name: str, size: int, spacing: float):
        self.size = max(1, int(size))
        self.spacing = max(0.0, float(spacing))
        self._font = None
        self._scale = 1.0
        resolved = _resolve_font(
            font_name,
            True,
            os.environ.get("KTV_FONT_FILE", ""),
            os.environ.get("KTV_FONT_INDEX", "0"),
        )
        if resolved is None:
            return
        path, index = resolved
        try:
            from PIL import ImageFont

            probe_size = 1000
            font = ImageFont.truetype(path, probe_size, index=index)
            reference_height = None
            try:
                from fontTools.ttLib import TTFont

                kwargs = {"fontNumber": index} if path.lower().endswith(".ttc") else {}
                ttf = TTFont(path, **kwargs)
                units_per_em = ttf["head"].unitsPerEm
                if "OS/2" in ttf:
                    os2 = ttf["OS/2"]
                    win_height = os2.usWinAscent + os2.usWinDescent
                    if win_height > 0:
                        reference_height = win_height * (probe_size / units_per_em)
                if reference_height is None and "hhea" in ttf:
                    hhea = ttf["hhea"]
                    line_height = hhea.ascent - hhea.descent
                    if line_height > 0:
                        reference_height = line_height * (probe_size / units_per_em)
                ttf.close()
            except Exception:
                reference_height = None
            if reference_height is None:
                ascent, descent = font.getmetrics()
                reference_height = float(ascent + descent)
            self._font = font
            self._scale = self.size / max(1.0, float(reference_height))
        except Exception:
            self._font = None

    def measure(self, text: str) -> float:
        if not text:
            return 0.0
        if self._font is not None:
            base_width = float(self._font.getlength(text)) * self._scale
        else:
            base_width = 0.0
            for character in text:
                if character.isspace():
                    base_width += self.size * 0.28
                elif ord(character) < 128:
                    base_width += self.size * 0.52
                else:
                    base_width += self.size * 0.88
        return base_width + max(0, len(text) - 1) * self.spacing


def _min_sweep_seconds() -> float:
    try:
        value = float(os.environ.get("KTV_SWEEP_MIN_MS", "80"))
    except ValueError:
        value = 80.0
    return min(0.4, max(0.04, value / 1000.0))


def _smooth_units(cue: dict, units: list[dict]) -> list[dict]:
    """Redistribute aligned character timings so the sweep never jumps in one frame."""
    if not units:
        return []
    start = max(0.0, float(cue.get("start", 0.0)))
    end = max(start + 0.04, float(cue.get("end", start + 0.04)))
    total = end - start
    count = len(units)
    spans = []
    for unit in units:
        unit_start = max(start, float(unit.get("start", start)))
        unit_end = max(unit_start, float(unit.get("end", unit_start)))
        spans.append((unit_start, unit_end))
    durations = [unit_end - unit_start for unit_start, unit_end in spans]
    # A pause between two characters belongs to the character being held.
    for index in range(1, count):
        gap = spans[index][0] - spans[index - 1][1]
        if gap > 0:
            durations[index - 1] += gap
    trailing = end - spans[-1][1]
    if trailing > 0:
        durations[-1] += trailing

    raw_total = sum(durations)
    if raw_total <= 0:
        durations = [total / count] * count
    else:
        scale = total / raw_total
        durations = [duration * scale for duration in durations]

    floor = min(_min_sweep_seconds(), total / count)
    excess = [max(0.0, duration - floor) for duration in durations]
    excess_total = sum(excess)
    base = total - floor * count
    if excess_total > 0 and base > 0:
        factor = base / excess_total
        durations = [floor + value * factor for value in excess]
    else:
        durations = [total / count] * count

    result = []
    cursor = start
    for unit, duration in zip(units, durations):
        result.append({**unit, "start": round(cursor, 4), "end": round(cursor + duration, 4)})
        cursor += duration
    result[-1]["end"] = round(end, 4)
    return result


def _units_for_render(cue: dict) -> list[dict]:
    units = [
        unit
        for unit in cue.get("units", [])
        if isinstance(unit, dict) and str(unit.get("text") or "")
    ]
    if units:
        return _smooth_units(cue, units)
    text = str(cue.get("text") or "")
    if not text:
        return []
    start = float(cue.get("start", 0.0))
    end = max(start + 0.04, float(cue.get("end", start + 0.04)))
    step = max(0.001, (end - start) / len(text))
    fallback = [
        {
            "text": character,
            "start": start + index * step,
            "end": start + (index + 1) * step,
        }
        for index, character in enumerate(text)
    ]
    return _smooth_units(cue, fallback)


def _active_clip_tags(
    cue: dict,
    measurer: _TextMeasurer,
    x0: float,
    x_min: int,
    x_max: int,
    height: int,
    outline: float,
) -> str:
    event_start = max(0.0, float(cue.get("start", 0.0)))
    tags = [f"\\clip({x_min},0,{x_min},{height})"]
    prefix = ""
    prefix_width = 0.0
    for unit in _units_for_render(cue):
        prefix += str(unit.get("text") or "")
        prefix_width = measurer.measure(prefix)
        begin_ms = max(
            0, int(round((float(unit.get("start", event_start)) - event_start) * 1000))
        )
        stop_ms = max(
            begin_ms + 1,
            int(round((float(unit.get("end", event_start)) - event_start) * 1000)),
        )
        target = min(x_max, max(x_min, int(round(x0 + prefix_width + outline * 0.5))))
        tags.append(f"\\t({begin_ms},{stop_ms},\\clip({x_min},0,{target},{height}))")
    if prefix_width <= 0:
        tags.append(f"\\t(0,1,\\clip({x_min},0,{x_max},{height}))")
    return "{" + "".join(tags) + "}"


def _cue_singing_span(cue: dict) -> tuple[float, float]:
    start = max(0.0, float(cue.get("start", 0.0)))
    end = max(start + 0.2, float(cue.get("end", start + 0.2)))
    return start, end


def build_ass(cues: dict, info: dict, width: int, height: int) -> str:
    width = max(320, int(width))
    height = max(240, int(height))
    lines = cues.get("lines") or []
    if not lines:
        raise ValueError("字幕时间轴为空")

    font = _font_name()
    current_size = max(32, int(round(height * 0.094)))
    next_size = current_size
    side_margin = max(36, int(round(width * 0.12)))
    spacing = max(1.2, round(current_size * 0.05, 1))
    measurer = _TextMeasurer(font, current_size, spacing)
    available_width = max(120, width - side_margin * 2)
    widest_line = max(
        measurer.measure(str(cue.get("text") or "")) for cue in lines
    )
    if widest_line > available_width:
        scale = available_width / widest_line
        current_size = max(28, int(round(current_size * scale)))
        next_size = current_size
        spacing = max(1.0, round(current_size * 0.05, 1))
        measurer = _TextMeasurer(font, current_size, spacing)

    intro_size = max(42, int(round(height * 0.085)))
    sub_size = max(22, int(round(height * 0.034)))
    # Taiwanese KTV layout: alternating upper-left / lower-right slots. Each line keeps
    # its slot while it is sung; the following line previews in the opposite slot.
    next_margin_v = max(28, int(round(height * 0.091)))
    current_margin_v = max(
        int(round(height * 0.217)),
        next_margin_v + int(round(current_size * 1.15)),
    )
    left_pos = f"\\an1\\pos({side_margin},{height - current_margin_v})"
    right_pos = f"\\an3\\pos({width - side_margin},{height - next_margin_v})"
    outline = round(max(2.6, current_size * 0.06), 1)
    active_outline = round(outline + 0.2, 1)
    amber = _style_colour("#FFB43B")
    warm_white = _style_colour("#FFF7EA")
    white = _style_colour("#FFFFFF")
    black = _style_colour("#000000")
    sung_blue = _style_colour(_sung_colour())
    ink = _style_colour("#000000")
    shadow = _style_colour("#000000", 0x40)
    panel = _style_colour("#000000", 0x60)

    first_start = float(lines[0].get("start", 0.0))
    countdown = first_start > 5.2
    if countdown:
        intro_end = min(2.8, max(0.0, first_start - 4.2))
    else:
        intro_end = min(3.0, max(0.0, first_start - 0.4)) if first_start > 2.4 else 0.0

    header = [
        "[Script Info]",
        "ScriptType: v4.00+",
        f"PlayResX: {width}",
        f"PlayResY: {height}",
        "WrapStyle: 2",
        "ScaledBorderAndShadow: yes",
        "YCbCr Matrix: TV.709",
        "",
        "[V4+ Styles]",
        (
            "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, "
            "OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, "
            "ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, "
            "Alignment, MarginL, MarginR, MarginV, Encoding"
        ),
        (
            f"Style: CurrentBase,{font},{current_size},{white},{white},{black},{shadow},"
            f"-1,0,0,0,100,100,{spacing},0,1,{outline},1.4,1,"
            f"{side_margin},{side_margin},{current_margin_v},1"
        ),
        (
            f"Style: CurrentActive,{font},{current_size},{sung_blue},{sung_blue},{white},{shadow},"
            f"-1,0,0,0,100,100,{spacing},0,1,{active_outline},0.8,1,"
            f"{side_margin},{side_margin},{current_margin_v},1"
        ),
        (
            f"Style: Next,{font},{next_size},{white},{white},{black},{shadow},"
            f"-1,0,0,0,100,100,{spacing},0,1,{outline},1.2,3,"
            f"{side_margin},{side_margin},{next_margin_v},1"
        ),
        (
            f"Style: IntroTitle,{font},{intro_size},{warm_white},{warm_white},{ink},{panel},"
            f"-1,0,0,0,100,100,2.0,0,1,3.4,1.6,7,{side_margin},{side_margin},"
            f"{max(28, int(round(height * 0.055)))},1"
        ),
        (
            f"Style: IntroSub,{font},{sub_size},{white},{white},{black},{panel},"
            f"0,0,0,0,100,100,2.2,0,1,2.2,1.0,7,{side_margin},{side_margin},"
            f"{max(18, int(round(height * 0.02)))},1"
        ),
        (
            f"Style: Count,{font},{max(40, int(round(height * 0.1)))},{amber},{amber},{ink},{panel},"
            f"-1,0,0,0,100,100,0,0,1,4.0,2.0,5,0,0,0,1"
        ),
        "",
        "[Events]",
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ]

    events: list[str] = []
    title = str(info.get("title") or "KTV")
    artist = str(info.get("artist") or "")
    if intro_end > 0:
        events.append(
            f"Dialogue: 2,{ass_time(0)},{ass_time(intro_end)},IntroTitle,,0,0,0,,"
            f"{{\\fad(250,250)}}{_escape_text(title)}"
        )
        if artist:
            events.append(
                f"Dialogue: 2,{ass_time(0.15)},{ass_time(intro_end)},IntroSub,,0,0,0,,"
                f"{{\\fad(250,250)}}{_escape_text(artist)}"
            )

    if countdown:
        countdown_start = first_start - 4.0
        for index, value in enumerate(("4", "3", "2", "1")):
            start = countdown_start + index
            events.append(
                f"Dialogue: 1,{ass_time(start)},{ass_time(start + 0.82)},Count,,0,0,0,,"
                f"{{\\fad(90,120)}}{value}"
            )

    spans = [_cue_singing_span(cue) for cue in lines]
    video_end = max(
        float(cues.get("duration", 0.0)),
        spans[-1][0] + 0.5,
        spans[-1][1],
    )

    def slot_layout(slot: str, text: str) -> tuple[str, float, int, int]:
        line_width = measurer.measure(text)
        if slot == "left":
            x0 = float(side_margin)
            position = left_pos
        else:
            right_edge = float(width - side_margin)
            x0 = right_edge - line_width
            position = right_pos
        pad = outline + 4.0
        x_min = max(0, int(round(x0 - pad)))
        x_max = min(width, int(round(x0 + line_width + pad)))
        return position, x0, x_min, x_max

    def emit_white(index: int, slot: str, start: float, end: float) -> None:
        if end <= start:
            return
        cue = lines[index]
        text = str(cue.get("text") or "")
        position, _, _, _ = slot_layout(slot, text)
        events.append(
            f"Dialogue: 1,{ass_time(start)},{ass_time(end)},Next,,0,0,0,,"
            f"{{{position}}}{_escape_text(text)}"
        )

    def emit_sung(index: int, slot: str, start: float, end: float) -> None:
        if end <= start:
            return
        cue = lines[index]
        text = str(cue.get("text") or "")
        position, x0, x_min, x_max = slot_layout(slot, text)
        clip_tags = _active_clip_tags(
            cue,
            measurer,
            x0,
            x_min,
            x_max,
            height,
            outline,
        )
        events.append(
            f"Dialogue: 0,{ass_time(start)},{ass_time(end)},CurrentBase,,0,0,0,,"
            f"{{{position}}}{_escape_text(text)}"
        )
        events.append(
            f"Dialogue: 2,{ass_time(start)},{ass_time(end)},CurrentActive,,0,0,0,,"
            f"{{{position}}}{clip_tags}{_escape_text(text)}"
        )

    # Alternating slots: even lines sing upper-left, odd lines sing lower-right.
    # A slot keeps its line blue until the opposite slot's line starts singing;
    # then it swaps straight to the line after that one as a white preview.
    for index, cue in enumerate(lines):
        start, _ = spans[index]
        slot = "left" if index % 2 == 0 else "right"
        preview_start = 0.0 if index < 2 else spans[index - 1][0]
        emit_white(index, slot, preview_start, start)
        if index + 1 < len(lines):
            blue_end = max(start + 0.2, spans[index + 1][0])
        else:
            blue_end = video_end
        emit_sung(index, slot, start, blue_end)

    return "\n".join([*header, *events]) + "\n"


def probe_video(path: Path) -> dict:
    command = [
        "ffprobe",
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=width,height,r_frame_rate:format=duration",
        "-of",
        "json",
        str(path),
    ]
    result = subprocess.run(command, capture_output=True, text=True, check=True)
    data = json.loads(result.stdout)
    stream = (data.get("streams") or [{}])[0]
    width = int(stream.get("width") or 0)
    height = int(stream.get("height") or 0)
    duration = float((data.get("format") or {}).get("duration") or 0.0)
    rate = str(stream.get("r_frame_rate") or "30/1")
    try:
        numerator, denominator = rate.split("/", 1)
        fps = float(numerator) / max(1.0, float(denominator))
    except ValueError:
        fps = 30.0
    if width <= 0 or height <= 0 or duration <= 0:
        raise ValueError("无法读取源视频尺寸或时长")
    return {"width": width, "height": height, "duration": duration, "fps": fps}


def _filter_path(path: Path) -> str:
    return str(path.resolve()).replace("\\", "/").replace(":", "\\:").replace("'", "\\'")


def _font_directory() -> Path | None:
    value = os.environ.get("KTV_FONT_FILE", "").strip()
    if not value:
        return None
    path = Path(value).expanduser()
    return path.parent if path.is_file() else None


def render_video(
    source_video: Path,
    audio: Path,
    cues: dict,
    info: dict,
    output: Path,
    *,
    ass_path: Path | None = None,
) -> dict:
    metadata = probe_video(source_video)
    ass_path = ass_path or output.with_suffix(".ass")
    ass_path.write_text(build_ass(cues, info, metadata["width"], metadata["height"]), encoding="utf-8")
    output.parent.mkdir(parents=True, exist_ok=True)
    ass_filter = f"ass='{_filter_path(ass_path)}'"
    font_directory = _font_directory()
    if font_directory is not None:
        ass_filter += f":fontsdir='{_filter_path(font_directory)}'"
    filters = f"scale=trunc(iw/2)*2:trunc(ih/2)*2,{ass_filter}"
    command = [
        "ffmpeg",
        "-v",
        "error",
        "-nostdin",
        "-y",
        "-i",
        str(source_video),
        "-i",
        str(audio),
        "-map",
        "0:v:0",
        "-map",
        "1:a:0",
        "-vf",
        filters,
        "-t",
        f"{metadata['duration']:.3f}",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "20",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-movflags",
        "+faststart",
        str(output),
    ]
    subprocess.run(command, check=True)
    return {
        "video": output,
        "ass": ass_path,
        "width": metadata["width"],
        "height": metadata["height"],
        "duration": metadata["duration"],
    }


def create_poster(video: Path, output: Path) -> Path | None:
    try:
        metadata = probe_video(video)
    except Exception:
        return None
    instant = max(0.0, metadata["duration"] * 0.18)
    command = [
        "ffmpeg",
        "-v",
        "error",
        "-nostdin",
        "-y",
        "-ss",
        f"{instant:.3f}",
        "-i",
        str(video),
        "-frames:v",
        "1",
        "-vf",
        "scale=960:-2",
        "-q:v",
        "3",
        str(output),
    ]
    try:
        subprocess.run(command, check=True)
    except subprocess.CalledProcessError:
        return None
    return output if output.is_file() and output.stat().st_size else None
