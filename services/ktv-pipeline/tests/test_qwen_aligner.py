from __future__ import annotations

import unittest
from array import array

from qwen_aligner import align_lines, encode_timestamp, enforce_monotonic, language_name


class Item:
    def __init__(self, text: str, start: float, end: float):
        self.text = text
        self.start_time = start
        self.end_time = end


class FakeModel:
    def align(self, *, audio, text, language):
        wave, rate = audio
        duration = len(wave) / rate
        chars = [char for char in text if not char.isspace()]
        step = max(0.01, (duration - 0.4) / max(1, len(chars)))
        items = []
        for index, char in enumerate(chars):
            start = 0.2 + index * step
            items.append(Item(char, start, min(duration, start + step * 0.9)))
        return [items]


class QwenAlignerTest(unittest.TestCase):
    def test_encode_uses_display_units_without_punctuation(self):
        words, prompt = encode_timestamp("爱你，China！\n第二句。", "Chinese")
        self.assertEqual(words, ["爱", "你", "China", "第", "二", "句"])
        self.assertTrue(prompt.startswith("<|audio_start|>"))
        self.assertTrue(prompt.endswith("<timestamp><timestamp>"))

    def test_language_names(self):
        self.assertEqual(language_name("zh"), "Chinese")
        self.assertEqual(language_name("ja"), "Japanese")
        self.assertEqual(language_name("en"), "English")

    def test_short_audio_uses_single_pass(self):
        wave = array("f", [0.0]) * (16000 * 5)
        words, chunks = align_lines(FakeModel(), wave, 16000, ["月亮代表我的心"], "Chinese")
        self.assertEqual(len(chunks), 1)
        self.assertEqual(len(words), 7)
        self.assertEqual(words[0]["start"], 0.2)

    def test_long_audio_is_segmented_and_monotonic(self):
        wave = array("f", [0.0]) * (16000 * 400)
        lines = ["月亮代表我的心"] * 6
        words, chunks = align_lines(FakeModel(), wave, 16000, lines, "Chinese")
        self.assertGreater(len(chunks), 1)
        self.assertTrue(words)
        self.assertTrue(all(a["start"] <= b["start"] for a, b in zip(words, words[1:])))

    def test_monotonic_correction(self):
        words = [
            {"word": "甲", "start": 1.0, "end": 1.5},
            {"word": "乙", "start": 1.2, "end": 1.1},
        ]
        self.assertGreater(enforce_monotonic(words), 0)
        self.assertGreaterEqual(words[1]["start"], words[0]["end"])
        self.assertGreater(words[1]["end"], words[1]["start"])


if __name__ == "__main__":
    unittest.main()
