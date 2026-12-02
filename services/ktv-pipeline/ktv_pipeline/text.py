from __future__ import annotations

import math
import re
import unicodedata
from dataclasses import dataclass
from difflib import SequenceMatcher
from typing import Iterable


class AlignmentError(ValueError):
    pass


CJK_RANGES = (
    "\u3400-\u4dbf"
    "\u4e00-\u9fff"
    "\uf900-\ufaff"
    "\u3040-\u30ff"
    "\uac00-\ud7af"
)
TOKEN_RE = re.compile(
    rf"[A-Za-z0-9]+(?:['’\-][A-Za-z0-9]+)*|[{CJK_RANGES}]|"
    rf"[^\sA-Za-z0-9{CJK_RANGES}]+|\s+"
)
LRC_TIME_RE = re.compile(r"\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]")
LRC_META_RE = re.compile(r"^\[(ar|ti|al|by|offset|length|re|ve):", re.I)
SECTION_RE = re.compile(
    r"^\[\s*(?:verse|chorus|pre[- ]?chorus|bridge|intro|outro|interlude|"
    r"主歌|副歌|前奏|间奏|間奏|尾奏|桥段|橋段)\s*\d*\s*\]$",
    re.I,
)
CREDIT_LABELS = (
    "作词|作詞|词|詞|作曲|曲|编曲|編曲|制作人|製作人|配唱制作人|配唱製作人|"
    "监制|監製|出品人|出品|发行|發行|op|sp|"
    "录音室|錄音室|录音棚|錄音棚|录音|錄音|混音室|母带工作室|母帶工作室|"
    "混音|母带|母帶|和声|和聲|伴唱|原唱|演唱|配唱|"
    "吉他|贝斯|貝斯|鼓|键盘|鍵盤|弦乐|弦樂|乐器|樂器|"
    "音频编辑|音頻編輯|人声编辑|人聲編輯|制作公司|製作公司|"
    "统筹|統籌|企划|企劃|宣传|宣傳|视觉|視覺|封面|设计|設計|"
    "lyrics?|composer|arranger|producer|mix(?:ing)?|master(?:ing)?|vocals?"
)
CREDIT_RE = re.compile(
    rf"^(?:{CREDIT_LABELS})(?:\s*[/&＆·、]\s*(?:{CREDIT_LABELS}))*\s*[:：]",
    re.I,
)
LEGAL_NOTICE_RE = re.compile(
    r"^[【\[][^】\]]{0,120}(?:著作权|著作權|版权|版權|许可|許可|授权|授權|翻唱|翻录|翻錄)"
    r"[^】\]]{0,120}[】\]]$"
)


@dataclass
class DisplayUnit:
    text: str
    key: str
    start: float = 0.0
    end: float = 0.0
    matched: bool = False

    def as_dict(self, source: str = "asr") -> dict:
        return {
            "text": self.text,
            "start": round(self.start, 3),
            "end": round(self.end, 3),
            "matched": self.matched,
            "timingSource": source if self.matched else "interpolated",
        }


@dataclass
class AsrAtom:
    text: str
    key: str
    start: float
    end: float


def normalize_key(value: str) -> str:
    value = unicodedata.normalize("NFKC", value).casefold()
    return "".join(
        char
        for char in value
        if unicodedata.category(char)[0] in {"L", "N"}
    )


def strip_leading_track_header(
    lines: list[str], *, title: str = "", artist: str = ""
) -> list[str]:
    """Remove leading song title/artist headers without touching later lyrics."""
    title_key = normalize_key(title)
    artist_key = normalize_key(artist)
    if not title_key and not artist_key:
        return list(lines)

    header_keys = {key for key in (title_key, artist_key) if key}
    if title_key and artist_key:
        header_keys.update((title_key + artist_key, artist_key + title_key))

    result = list(lines)
    while result:
        key = normalize_key(result[0])
        is_header = key in header_keys
        if not is_header and title_key and artist_key:
            for first, second in ((title_key, artist_key), (artist_key, title_key)):
                if (
                    key.startswith(first)
                    and key.endswith(second)
                    and len(key) <= len(first) + len(second) + 8
                ):
                    is_header = True
                    break
        if not is_header:
            break
        result.pop(0)
    return result


def detect_language(text: str) -> str:
    if re.search(r"[\u3040-\u30ff]", text):
        return "ja"
    if re.search(r"[\uac00-\ud7af]", text):
        return "ko"
    if re.search(r"[\u3400-\u9fff]", text):
        return "zh"
    return "en"


def lrc_seconds(minutes: str, seconds: str) -> float:
    return int(minutes) * 60 + float(seconds.replace(":", "."))


def parse_lyrics(raw: str, *, include_inline_credit: bool = False) -> list[str]:
    """Turn plain text or LRC into display lines without inventing words."""
    text = raw.replace("\ufeff", "").replace("\r\n", "\n").replace("\r", "\n")
    parsed: list[tuple[float | None, str]] = []
    for original in text.split("\n"):
        line = original.strip()
        if not line or LRC_META_RE.match(line):
            continue
        times = [lrc_seconds(*match.groups()) for match in LRC_TIME_RE.finditer(line)]
        content = LRC_TIME_RE.sub("", line).strip()
        if not content or SECTION_RE.match(content):
            continue
        if not include_inline_credit and CREDIT_RE.match(content):
            continue
        if LEGAL_NOTICE_RE.match(content):
            continue
        if times:
            parsed.extend((instant, content) for instant in times)
        else:
            parsed.append((None, content))

    if parsed and all(instant is not None for instant, _ in parsed):
        parsed.sort(key=lambda row: row[0] or 0.0)
    return [content for _, content in parsed]


def _append_neutral(units: list[DisplayUnit], pending: list[str], token: str) -> list[str]:
    if units:
        units[-1].text += token
        return pending
    pending.append(token)
    return pending


def tokenize_line(line: str) -> list[DisplayUnit]:
    """Split a lyric line into timed units while preserving its exact text."""
    units: list[DisplayUnit] = []
    pending: list[str] = []
    for match in TOKEN_RE.finditer(line):
        token = match.group(0)
        key = normalize_key(token) if not token.isspace() else ""
        if key:
            unit = DisplayUnit(text=token, key=key)
            if pending:
                unit.text = "".join(pending) + unit.text
                pending.clear()
            units.append(unit)
        else:
            pending = _append_neutral(units, pending, token)

    if pending:
        if units:
            units[-1].text += "".join(pending)
        else:
            # Punctuation-only lines cannot carry a reliable sung onset.
            return []
    if "".join(unit.text for unit in units) != line:
        raise ValueError(f"Lyric tokenization changed text: {line!r}")
    return units


def _duration_weight(value: str) -> int:
    if not value:
        return 1
    if re.fullmatch(r"[A-Za-z0-9']+", value):
        return max(2, min(8, len(value)))
    return 1


def asr_atoms(words: Iterable[dict], language: str) -> list[AsrAtom]:
    atoms: list[AsrAtom] = []
    for word in words:
        text = str(word.get("word") or word.get("text") or "")
        start = float(word.get("start", 0.0))
        end = float(word.get("end", start))
        if not math.isfinite(start) or not math.isfinite(end):
            continue
        if end < start:
            start, end = end, start
        if end - start < 0.012:
            end = start + 0.012

        parts: list[tuple[str, str]] = []
        for match in TOKEN_RE.finditer(text):
            token = match.group(0)
            key = normalize_key(token)
            if key:
                parts.append((token, key))
        if not parts:
            continue

        weights = [_duration_weight(key) for _, key in parts]
        total_weight = sum(weights)
        cursor = start
        for index, ((token, key), weight) in enumerate(zip(parts, weights)):
            if index == len(parts) - 1:
                stop = end
            else:
                stop = start + (end - start) * sum(weights[: index + 1]) / total_weight
            atoms.append(AsrAtom(text=token, key=key, start=cursor, end=max(cursor + 0.012, stop)))
            cursor = stop

    atoms.sort(key=lambda atom: (atom.start, atom.end))
    for previous, current in zip(atoms, atoms[1:]):
        if current.start < previous.start:
            current.start = previous.start
        if current.start == current.end:
            current.end = current.start + 0.012
    return atoms


def _distribute(
    units: list[DisplayUnit],
    begin: float,
    end: float,
    *,
    mark_matched: bool = False,
) -> None:
    if not units:
        return
    begin = max(0.0, begin)
    end = max(begin + 0.04 * len(units), end)
    weights = [_duration_weight(unit.key) for unit in units]
    total = sum(weights)
    cursor = begin
    for index, (unit, weight) in enumerate(zip(units, weights)):
        if index == len(units) - 1:
            stop = end
        else:
            stop = begin + (end - begin) * sum(weights[: index + 1]) / total
        unit.start = cursor
        unit.end = max(cursor + 0.035, stop)
        unit.matched = mark_matched
        cursor = stop


def _repair_tail_cues(cues: list[dict], duration: float) -> None:
    """Keep lyrics visible when the aligner predicts past the end of the video."""
    tail_start = len(cues)
    while tail_start > 0 and cues[tail_start - 1]["end"] - cues[tail_start - 1]["start"] < 0.05:
        tail_start -= 1
    if tail_start == len(cues):
        return

    anchor = max(0, tail_start - 1)
    window_start = max(0.0, float(cues[anchor]["start"]))
    window_end = duration
    if window_end - window_start < 0.5:
        window_start = max(0.0, window_end - 2.0)

    tail = cues[anchor:]
    weights = [
        max(
            1,
            sum(_duration_weight(str(unit.get("text") or "")) for unit in cue.get("units", []))
            or _duration_weight(str(cue.get("text") or "")),
        )
        for cue in tail
    ]
    total = sum(weights)
    cursor = window_start
    for cue, weight in zip(tail, weights):
        line_end = cursor + (window_end - window_start) * weight / total
        units = cue.get("units") or []
        unit_weights = [
            _duration_weight(str(unit.get("text") or "")) for unit in units
        ] or [1]
        unit_total = sum(unit_weights)
        unit_cursor = cursor
        for index, (unit, unit_weight) in enumerate(zip(units, unit_weights)):
            stop = (
                line_end
                if index == len(units) - 1
                else unit_cursor + (line_end - cursor) * unit_weight / unit_total
            )
            unit["start"] = round(unit_cursor, 3)
            unit["end"] = round(min(duration, max(unit_cursor + 0.035, stop)), 3)
            unit["timingSource"] = "interpolated"
            unit_cursor = stop
        cue["start"] = round(cursor, 3)
        cue["end"] = round(min(duration, line_end), 3)
        cursor = line_end


def align_lyric_lines(
    lines: list[str],
    words: Iterable[dict],
    *,
    duration: float,
    language: str | None = None,
    min_coverage: float = 0.45,
    source: str = "asr",
) -> dict:
    """Align known lyric units to ASR word times and interpolate sparse runs."""
    if not lines:
        raise AlignmentError("没有可用歌词")
    if duration <= 0:
        raise AlignmentError("视频时长无效")

    language = language or detect_language("\n".join(lines))
    atoms = asr_atoms(words, language)
    if not atoms:
        raise AlignmentError("ASR 没有返回逐字/逐词时间，无法生成 KTV 时间轴")

    line_units: list[list[DisplayUnit]] = [tokenize_line(line) for line in lines]
    flat: list[DisplayUnit] = [unit for units in line_units for unit in units]
    expected = [unit.key for unit in flat]
    observed = [atom.key for atom in atoms]
    if not expected:
        raise AlignmentError("歌词中没有可对齐的文字")

    matcher = SequenceMatcher(None, expected, observed, autojunk=False)
    matches: dict[int, AsrAtom] = {}
    for block in matcher.get_matching_blocks():
        for offset in range(block.size):
            matches[block.a + offset] = atoms[block.b + offset]

    matched_indices = sorted(matches)
    coverage = len(matched_indices) / len(flat)
    if coverage < min_coverage:
        raise AlignmentError(
            f"歌词与演唱的匹配度过低（{coverage:.0%}），请核对歌名、版本或手工歌词"
        )

    for index, atom in matches.items():
        flat[index].start = atom.start
        flat[index].end = atom.end
        flat[index].matched = True

    anchor_positions = [-1, *matched_indices, len(flat)]
    fallback_runs = 0
    for left_pos, right_pos in zip(anchor_positions, anchor_positions[1:]):
        run = flat[left_pos + 1 : right_pos]
        if not run:
            continue
        fallback_runs += 1
        left_end = flat[left_pos].end if left_pos >= 0 else None
        right_start = flat[right_pos].start if right_pos < len(flat) else None

        if left_end is not None and right_start is not None:
            begin = left_end
            end = max(begin + 0.04 * len(run), right_start)
            end = min(duration, end)
        elif right_start is not None:
            estimate = min(6.0, max(0.8, 0.22 * sum(_duration_weight(u.key) for u in run)))
            begin = max(0.0, right_start - estimate)
            end = max(begin + 0.04 * len(run), right_start)
        elif left_end is not None:
            estimate = min(6.0, max(0.8, 0.22 * sum(_duration_weight(u.key) for u in run)))
            begin = left_end
            end = min(duration, begin + estimate)
        else:
            begin = 0.15
            end = min(duration, max(1.0, 0.32 * sum(_duration_weight(u.key) for u in run)))
        _distribute(run, begin, end)

    cursor = 0.0
    for unit in flat:
        unit.start = min(duration, max(cursor, unit.start))
        unit.end = min(duration, max(unit.start + 0.035, unit.end))
        cursor = unit.end

    cues: list[dict] = []
    flat_cursor = 0
    fallback_lines = 0
    for line, units in zip(lines, line_units):
        if not units:
            continue
        line_units_slice = flat[flat_cursor : flat_cursor + len(units)]
        flat_cursor += len(units)
        if not any(unit.matched for unit in line_units_slice):
            fallback_lines += 1
        cues.append(
            {
                "text": line,
                "start": round(line_units_slice[0].start, 3),
                "end": round(line_units_slice[-1].end, 3),
                "units": [unit.as_dict(source) for unit in line_units_slice],
            }
        )

    if not cues:
        raise AlignmentError("歌词没有可渲染的唱句")

    _repair_tail_cues(cues, duration)

    return {
        "language": language,
        "duration": round(duration, 3),
        "source": source,
        "coverage": round(coverage, 4),
        "fallbackRuns": fallback_runs,
        "fallbackLines": fallback_lines,
        "lines": cues,
    }


def cues_to_plain(cues: dict) -> str:
    return "\n".join(cue["text"] for cue in cues.get("lines", []))
