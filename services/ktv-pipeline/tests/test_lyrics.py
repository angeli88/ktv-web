from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from ktv_pipeline.lyric_providers import fetch_netease, fetch_qq
from ktv_pipeline.lyrics import LyricsError, fetch_lyrics, prepare_lyrics
from ktv_pipeline.text import parse_lyrics


class LyricsParsingTest(unittest.TestCase):
    def test_credit_lines_from_qq_and_netease_are_removed(self):
        raw = "词：孙仪\n曲：翁清渓\n编曲：卢东尼\n你问我爱你有多深"
        self.assertEqual(parse_lyrics(raw), ["你问我爱你有多深"])


class ProviderParsingTest(unittest.TestCase):
    def test_netease_prefers_close_duration_and_cleans_header(self):
        def fake_json(url, **_kwargs):
            if "cloudsearch" in url:
                return {
                    "result": {
                        "songs": [
                            {
                                "id": 1847408145,
                                "name": "月亮代表我的心",
                                "ar": [{"name": "邓丽君"}],
                                "dt": 208813,
                            }
                        ]
                    }
                }
            if "/lyric?" in url:
                return {
                    "lrc": {
                        "lyric": (
                            "[00:00.00]月亮代表我的心 - 邓丽君\n"
                            "[00:00.00]作词 : 孙仪\n"
                            "[00:12.42]你问我爱你有多深\n"
                            "[00:18.38]我爱你有几分\n"
                        )
                    }
                }
            raise AssertionError(url)

        with patch("ktv_pipeline.lyric_providers._get_json", side_effect=fake_json):
            result = fetch_netease("月亮代表我的心", "邓丽君", 208.747)
        self.assertIsNotNone(result)
        self.assertEqual(result["provider"], "网易云音乐")
        self.assertEqual(result["lines"], ["你问我爱你有多深", "我爱你有几分"])
        self.assertGreaterEqual(result["score"], 20)

    def test_qq_plain_lyric_is_parsed(self):
        def fake_json(url, **_kwargs):
            if "search/search_by_type" in url:
                return {
                    "code": 0,
                    "data": {
                        "song": [
                            {
                                "mid": "003nYgF01aN0yF",
                                "name": "月亮代表我的心",
                                "singer": [{"name": "邓丽君"}],
                                "interval": 208,
                            }
                        ]
                    },
                }
            if "/song/003nYgF01aN0yF/lyric" in url:
                return {
                    "code": 0,
                    "data": {
                        "crypt": 0,
                        "lyric": (
                            "[00:00.00]月亮代表我的心 - 邓丽君\n"
                            "[00:01.00]词：孙仪\n"
                            "[00:12.42]你问我爱你有多深\n"
                        ),
                    },
                }
            raise AssertionError(url)

        with patch("ktv_pipeline.lyric_providers._server_base", return_value=None):
            with patch("ktv_pipeline.lyric_providers._get_json", side_effect=fake_json):
                result = fetch_qq("月亮代表我的心", "邓丽君", 208.747)
        self.assertIsNotNone(result)
        self.assertEqual(result["provider"], "QQ音乐")
        self.assertEqual(result["lines"], ["你问我爱你有多深"])

    def test_qq_versioned_header_is_removed(self):
        def fake_json(url, **_kwargs):
            if "search/search_by_type" in url:
                return {
                    "code": 0,
                    "data": {
                        "song": [
                            {
                                "mid": "versioned",
                                "name": "月亮代表我的心",
                                "singer": [{"name": "邓丽君"}],
                                "interval": 212,
                            }
                        ]
                    },
                }
            if "/song/versioned/lyric" in url:
                return {
                    "code": 0,
                    "data": {
                        "crypt": 0,
                        "lyric": (
                            "[00:00.00]月亮代表我的心 (3D版) - 邓丽君\n"
                            "[00:12.42]你问我爱你有多深\n"
                        ),
                    },
                }
            raise AssertionError(url)

        with patch("ktv_pipeline.lyric_providers._server_base", return_value=None):
            with patch("ktv_pipeline.lyric_providers._get_json", side_effect=fake_json):
                result = fetch_qq("月亮代表我的心", "邓丽君", 208.747)
        self.assertEqual(result["lines"], ["你问我爱你有多深"])


class ProviderOrderTest(unittest.TestCase):
    def test_netease_is_used_before_qq(self):
        expected = {"provider": "网易云音乐", "lines": ["你问我爱你有多深"], "source": "netease"}
        with patch("ktv_pipeline.lyrics.fetch_netease", return_value=expected) as netease:
            with patch("ktv_pipeline.lyrics.fetch_qq") as qq:
                result = fetch_lyrics(
                    "月亮代表我的心", "邓丽君", 208.747, sources=["netease", "qq", "lrclib"]
                )
        self.assertEqual(result["provider"], "网易云音乐")
        netease.assert_called_once()
        qq.assert_not_called()

    def test_falls_back_to_qq_then_lrclib(self):
        qq_result = {"provider": "QQ音乐", "lines": ["你问我爱你有多深"], "source": "qq"}
        with patch("ktv_pipeline.lyrics.fetch_netease", side_effect=RuntimeError("down")):
            with patch("ktv_pipeline.lyrics.fetch_qq", return_value=qq_result):
                result = fetch_lyrics(
                    "月亮代表我的心", "邓丽君", 208.747, sources=["netease", "qq", "lrclib"]
                )
        self.assertEqual(result["provider"], "QQ音乐")

        lrclib_result = {"provider": "LRCLIB", "lines": ["你问我爱你有多深"], "source": "lrclib"}
        with patch("ktv_pipeline.lyrics.fetch_netease", return_value=None):
            with patch("ktv_pipeline.lyrics.fetch_qq", return_value=None):
                with patch("ktv_pipeline.lyrics._fetch_lrclib", return_value=lrclib_result):
                    result = fetch_lyrics(
                        "月亮代表我的心", "邓丽君", 208.747, sources=["netease", "qq", "lrclib"]
                    )
        self.assertEqual(result["provider"], "LRCLIB")

    def test_all_sources_missing_raises(self):
        with patch("ktv_pipeline.lyrics.fetch_netease", return_value=None):
            with patch("ktv_pipeline.lyrics.fetch_qq", return_value=None):
                with patch("ktv_pipeline.lyrics._fetch_lrclib", return_value=None):
                    with self.assertRaises(LyricsError):
                        fetch_lyrics(
                            "月亮代表我的心",
                            "邓丽君",
                            208.747,
                            sources=["netease", "qq", "lrclib"],
                        )

    def test_manual_lyrics_skip_network(self):
        with tempfile.TemporaryDirectory() as directory:
            with patch("ktv_pipeline.lyrics.fetch_netease") as netease:
                result = prepare_lyrics(
                    title="月亮代表我的心",
                    artist="邓丽君",
                    duration=208.747,
                    raw="你问我爱你有多深\n我爱你有几分",
                    output=Path(directory) / "lyrics.txt",
                )
        self.assertEqual(result["provider"], "manual")
        self.assertEqual(result["lines"], ["你问我爱你有多深", "我爱你有几分"])
        netease.assert_not_called()


if __name__ == "__main__":
    unittest.main()
