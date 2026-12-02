from __future__ import annotations

import unittest

from ktv_pipeline.text import (
    align_lyric_lines,
    parse_lyrics,
    strip_leading_track_header,
    tokenize_line,
)


class LyricsParsingTest(unittest.TestCase):
    def test_plain_text_removes_credits_and_sections(self):
        raw = """
作词：甲
作曲：乙
[Verse 1]
月亮代表我的心

你问我爱你有多深
"""
        self.assertEqual(parse_lyrics(raw), ["月亮代表我的心", "你问我爱你有多深"])

    def test_lrc_order_and_metadata(self):
        raw = "[ar:歌手]\n[00:12.50]第二句\n[00:02.00]第一句\n"
        self.assertEqual(parse_lyrics(raw), ["第一句", "第二句"])

    def test_extended_credit_lines_and_legal_notice_are_removed(self):
        raw = """
重启人生游戏-戴羽彤
作词 : 学松
作曲 : 学松
配唱制作人：任寒冰
制作人：一寸光年团队
吉他：楠哈哈
混音/母带：张鸣利
音频编辑：张一白
制作公司&OP：一寸光年
【未经著作权人许可不得翻唱翻录或使用】
跟世界请个假
"""
        self.assertEqual(parse_lyrics(raw), ["重启人生游戏-戴羽彤", "跟世界请个假"])

    def test_track_header_is_removed_only_at_start(self):
        lines = ["重启人生游戏-戴羽彤", "跟世界请个假", "重启人生游戏-戴羽彤"]
        self.assertEqual(
            strip_leading_track_header(
                lines, title="重启人生游戏", artist="戴羽彤"
            ),
            ["跟世界请个假", "重启人生游戏-戴羽彤"],
        )

    def test_tokenization_preserves_text(self):
        line = "爱你，China！"
        units = tokenize_line(line)
        self.assertEqual("".join(unit.text for unit in units), line)
        self.assertEqual([unit.key for unit in units], ["爱", "你", "china"])


class AlignmentTest(unittest.TestCase):
    def test_maps_words_and_interpolates_missing_text(self):
        words = [
            {"word": "月", "start": 1.0, "end": 1.2},
            {"word": "亮", "start": 1.2, "end": 1.45},
            {"word": "代表", "start": 1.55, "end": 1.9},
            {"word": "我的", "start": 2.0, "end": 2.3},
            {"word": "心", "start": 2.3, "end": 2.55},
        ]
        result = align_lyric_lines(["月亮代表我的心"], words, duration=3.0)
        units = result["lines"][0]["units"]
        self.assertGreaterEqual(result["coverage"], 0.6)
        self.assertEqual(units[0]["start"], 1.0)
        self.assertEqual(units[-1]["end"], 2.55)
        self.assertEqual(units[0]["timingSource"], "asr")
        self.assertTrue(all(a["start"] <= b["start"] for a, b in zip(units, units[1:])))

    def test_marks_qwen_as_timing_source(self):
        words = [{"word": "月亮代表我的心", "start": 1.0, "end": 2.5}]
        result = align_lyric_lines(
            ["月亮代表我的心"], words, duration=3.0, min_coverage=0.9, source="qwen"
        )
        self.assertEqual(result["source"], "qwen")
        self.assertEqual(result["lines"][0]["units"][0]["timingSource"], "qwen")

    def test_rejects_unrelated_recognition(self):
        words = [{"word": "完全不同", "start": 1.0, "end": 1.5}]
        with self.assertRaises(ValueError):
            align_lyric_lines(["月亮代表我的心"], words, duration=3.0, min_coverage=0.5)

    def test_multiple_lines_stay_monotonic(self):
        words = [
            {"word": "第一", "start": 0.5, "end": 0.9},
            {"word": "句", "start": 0.9, "end": 1.1},
            {"word": "第二", "start": 1.5, "end": 1.9},
            {"word": "句", "start": 1.9, "end": 2.2},
        ]
        result = align_lyric_lines(["第一句", "第二句"], words, duration=3.0)
        units = [unit for cue in result["lines"] for unit in cue["units"]]
        self.assertTrue(all(a["start"] <= b["start"] for a, b in zip(units, units[1:])))
        self.assertGreaterEqual(result["lines"][0]["end"], result["lines"][0]["start"])

    def test_trailing_lines_beyond_duration_stay_visible(self):
        words = [
            {"word": "第一句", "start": 4.0, "end": 4.5},
            {"word": "第二句", "start": 4.6, "end": 5.1},
            {"word": "第三句", "start": 5.2, "end": 5.7},
        ]
        result = align_lyric_lines(
            ["第一句", "第二句", "第三句"], words, duration=3.0, source="qwen"
        )
        cues = result["lines"]
        self.assertTrue(all(cue["end"] > cue["start"] for cue in cues))
        self.assertAlmostEqual(cues[-1]["end"], 3.0, places=3)
        self.assertTrue(
            all(unit["timingSource"] == "interpolated" for cue in cues for unit in cue["units"])
        )


if __name__ == "__main__":
    unittest.main()
