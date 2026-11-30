from __future__ import annotations

import unittest
from unittest.mock import patch

from ktv_pipeline.render import ass_time, build_ass


def style_fields(ass: str, name: str) -> list[str]:
    line = next(row for row in ass.splitlines() if row.startswith(f"Style: {name},"))
    return line.split(",")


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

    def test_current_is_left_and_next_is_right(self):
        cues = {
            "duration": 8.0,
            "lines": [
                {"text": "第一句", "start": 3.0, "end": 4.0, "units": []},
                {"text": "第二句", "start": 4.0, "end": 5.0, "units": []},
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
        self.assertIn("Dialogue: 1,0:00:03.00,0:00:04.04,Next", ass)
        intro = next(line for line in ass.splitlines() if ",IntroTitle," in line)
        self.assertIn("0:00:02.60", intro)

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
