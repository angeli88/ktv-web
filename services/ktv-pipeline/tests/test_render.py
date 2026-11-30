from __future__ import annotations

import re
import unittest
from unittest.mock import patch

from ktv_pipeline.render import ass_time, build_ass


def style_fields(ass: str, name: str) -> list[str]:
    line = next(row for row in ass.splitlines() if row.startswith(f"Style: {name},"))
    return line.split(",")


def ass_seconds(value: str) -> float:
    hours, minutes, seconds = value.split(":")
    return int(hours) * 3600 + int(minutes) * 60 + float(seconds)


class AssTest(unittest.TestCase):
    def test_timestamp(self):
        self.assertEqual(ass_time(3723.456), "1:02:03.46")

    def test_active_layer_follows_karaoke_units(self):
        cues = {
            "duration": 4.0,
            "lines": [
                {
                    "text": "月亮代表我的心",
                    "start": 2.8,
                    "end": 3.8,
                    "units": [
                        {"text": "月", "start": 2.8, "end": 3.0},
                        {"text": "亮", "start": 3.0, "end": 3.2},
                        {"text": "代表我的心", "start": 3.2, "end": 3.8},
                    ],
                }
            ],
        }
        ass = build_ass(cues, {"title": "测试歌曲", "artist": "测试歌手"}, 1280, 720)
        self.assertIn("[V4+ Styles]", ass)
        self.assertIn("Dialogue: 0,0:00:02.80,0:00:04.00,CurrentBase", ass)
        self.assertIn("Dialogue: 2,0:00:02.80,0:00:04.00,CurrentActive", ass)
        self.assertIn(r"\clip(", ass)
        self.assertIn(r"\t(0,200,\clip(", ass)
        self.assertIn(r"\t(200,400,\clip(", ass)
        self.assertIn("月亮代表我的心", ass)
        self.assertNotIn(r"\kf", ass)
        self.assertIn("测试歌曲", ass)

    def test_lines_alternate_between_left_and_right_slots(self):
        cues = {
            "duration": 20.0,
            "lines": [
                {"text": "第一句", "start": 10.0, "end": 12.0, "units": []},
                {"text": "第二句", "start": 12.0, "end": 14.0, "units": []},
                {"text": "第三句", "start": 14.0, "end": 16.0, "units": []},
                {"text": "第四句", "start": 16.0, "end": 18.0, "units": []},
            ],
        }
        ass = build_ass(cues, {"title": "测试歌曲"}, 1280, 720)
        current = style_fields(ass, "CurrentBase")
        active = style_fields(ass, "CurrentActive")
        preview = style_fields(ass, "Next")
        self.assertEqual(current[18], "1")
        self.assertEqual(active[18], "1")
        self.assertEqual(preview[18], "3")
        self.assertGreater(int(current[21]), int(preview[21]))
        # First line previews upper-left, then is sung in place.
        self.assertIn(r"{\an1\pos(154,564)}第一句", ass)
        self.assertIn(
            "Dialogue: 1,0:00:00.00,0:00:10.00,Next,,0,0,0,,"
            r"{\an1\pos(154,564)}第一句",
            ass,
        )
        self.assertIn(
            "Dialogue: 2,0:00:10.00,0:00:12.00,CurrentActive,,0,0,0,,"
            r"{\an1\pos(154,564)}",
            ass,
        )
        # Second line previews lower-right while the first is sung.
        self.assertIn(
            "Dialogue: 1,0:00:00.00,0:00:12.00,Next,,0,0,0,,"
            r"{\an3\pos(1126,654)}第二句",
            ass,
        )
        # Second line then sings lower-right; the upper-left swaps to the third
        # line as a white preview at the same moment.
        self.assertIn(
            "Dialogue: 2,0:00:12.00,0:00:14.00,CurrentActive,,0,0,0,,"
            r"{\an3\pos(1126,654)}",
            ass,
        )
        self.assertIn(
            "Dialogue: 1,0:00:12.00,0:00:14.00,Next,,0,0,0,,"
            r"{\an1\pos(154,564)}第三句",
            ass,
        )
        self.assertIn(
            "Dialogue: 2,0:00:14.00,0:00:16.00,CurrentActive,,0,0,0,,"
            r"{\an1\pos(154,564)}",
            ass,
        )
        self.assertIn(
            "Dialogue: 1,0:00:14.00,0:00:16.00,Next,,0,0,0,,"
            r"{\an3\pos(1126,654)}第四句",
            ass,
        )
        self.assertIn(
            "Dialogue: 2,0:00:16.00,0:00:20.00,CurrentActive,,0,0,0,,"
            r"{\an3\pos(1126,654)}",
            ass,
        )
        intro = next(line for line in ass.splitlines() if ",IntroTitle," in line)
        self.assertIn("0:00:02.80", intro)

    def test_only_one_line_is_swept_at_a_time(self):
        cues = {
            "duration": 20.0,
            "lines": [
                {"text": f"第{i}句", "start": 10.0 + i * 2, "end": 12.0 + i * 2, "units": []}
                for i in range(4)
            ],
        }
        ass = build_ass(cues, {"title": "测试歌曲"}, 1280, 720)
        active = [
            line
            for line in ass.splitlines()
            if ",CurrentActive," in line
        ]
        times = []
        for line in active:
            _, start, end, *_ = line.split(",", 4)
            times.append((ass_seconds(start), ass_seconds(end)))
        times.sort()
        for (_, first_end), (second_start, _) in zip(times, times[1:]):
            self.assertLessEqual(first_end, second_start + 0.001)

    def test_right_slot_sweeps_from_right_aligned_text_start(self):
        cues = {
            "duration": 6.0,
            "lines": [
                {"text": "上一句", "start": 1.0, "end": 2.0, "units": []},
                {"text": "下一句", "start": 2.0, "end": 5.0, "units": []},
            ],
        }
        ass = build_ass(cues, {"title": "测试歌曲"}, 1280, 720)
        right_active = next(
            line
            for line in ass.splitlines()
            if ",CurrentActive," in line and "下一句" in line
        )
        clip = right_active.split(r"\clip(", 1)[1]
        x_min = int(clip.split(",", 1)[0])
        self.assertGreater(x_min, 640)
        self.assertIn(r"{\an3\pos(1126,654)}", right_active)

    def test_short_aligned_units_are_smoothed_for_the_sweep(self):
        cues = {
            "duration": 6.0,
            "lines": [
                {
                    "text": "我爱你有几分",
                    "start": 1.0,
                    "end": 4.0,
                    "units": [
                        {"text": "我", "start": 1.0, "end": 1.24},
                        {"text": "爱", "start": 1.24, "end": 2.12},
                        {"text": "你", "start": 2.12, "end": 2.132},
                        {"text": "有", "start": 3.68, "end": 4.0},
                        {"text": "几", "start": 4.0, "end": 4.012},
                        {"text": "分", "start": 4.012, "end": 4.024},
                    ],
                }
            ],
        }
        ass = build_ass(cues, {"title": "测试歌曲"}, 1280, 720)
        active = next(line for line in ass.splitlines() if ",CurrentActive," in line)
        steps = [
            (int(begin), int(end))
            for begin, end in re.findall(r"\\t\((\d+),(\d+),", active)
        ]
        self.assertTrue(steps)
        self.assertEqual(steps[0][0], 0)
        self.assertAlmostEqual(steps[-1][1], 3000, delta=2)
        for (_, end), (next_begin, _) in zip(steps, steps[1:]):
            self.assertLessEqual(abs(next_begin - end), 1)
        for begin, end in steps:
            self.assertGreaterEqual(end - begin, 70)

    def test_taiwan_ktv_colours(self):
        cues = {
            "duration": 4.0,
            "lines": [{"text": "月亮代表我的心", "start": 1.0, "end": 2.0, "units": []}],
        }
        ass = build_ass(cues, {"title": "测试歌曲"}, 1280, 720)
        base = style_fields(ass, "CurrentBase")
        active = style_fields(ass, "CurrentActive")
        preview = style_fields(ass, "Next")
        self.assertEqual(base[3], "&H00FFFFFF")
        self.assertEqual(base[5], "&H00000000")
        self.assertEqual(active[3], "&H00FF3800")
        self.assertEqual(active[5], "&H00FFFFFF")
        self.assertEqual(preview[3], "&H00FFFFFF")
        self.assertEqual(preview[5], "&H00000000")

    def test_sung_colour_can_be_overridden(self):
        cues = {
            "duration": 4.0,
            "lines": [{"text": "月亮代表我的心", "start": 1.0, "end": 2.0, "units": []}],
        }
        with patch.dict("os.environ", {"KTV_LYRIC_SUNG_COLOR": "#0055FF"}):
            ass = build_ass(cues, {"title": "测试歌曲"}, 1280, 720)
        self.assertEqual(style_fields(ass, "CurrentActive")[3], "&H00FF5500")

    def test_short_intro_does_not_cover_first_lyric(self):
        cues = {
            "duration": 4.0,
            "lines": [{"text": "马上开唱", "start": 1.0, "end": 2.0, "units": []}],
        }
        ass = build_ass(cues, {"title": "测试歌曲"}, 1280, 720)
        self.assertNotIn(",IntroTitle,", ass)

if __name__ == "__main__":
    unittest.main()
