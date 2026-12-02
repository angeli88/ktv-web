from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from ktv_pipeline.lyric_providers import Candidate, fetch_netease, fetch_netease_candidate, fetch_qq
from ktv_pipeline.lyrics import (
    LyricsError,
    fetch_lyric_candidate,
    fetch_lyrics,
    prepare_lyrics,
    search_lyric_candidates,
)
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

    def test_manual_lyrics_drop_track_header_and_credits(self):
        raw = """
重启人生游戏-戴羽彤
作词 : 学松
作曲 : 学松
配唱制作人：任寒冰
吉他：楠哈哈
混音/母带：张鸣利
音频编辑：张一白
制作公司&OP：一寸光年
【未经著作权人许可不得翻唱翻录或使用】
跟世界请个假
从人间蒸个发
"""
        with tempfile.TemporaryDirectory() as directory:
            result = prepare_lyrics(
                title="重启人生游戏",
                artist="戴羽彤",
                duration=215.157,
                raw=raw,
                output=Path(directory) / "lyrics.txt",
            )
        self.assertEqual(result["lines"], ["跟世界请个假", "从人间蒸个发"])


class LyricSelectionTest(unittest.TestCase):
    def test_search_interleaves_provider_candidates_and_reports_partial_errors(self):
        netease = Candidate("1", "月亮代表我的心", "邓丽君", 208, 12)
        qq = Candidate("mid-1", "月亮代表我的心", "邓丽君", 209, 11)
        lrclib = Candidate("9", "月亮代表我的心", "邓丽君", 208, 10, synced=True)
        with patch(
            "ktv_pipeline.lyrics.search_netease_candidates",
            return_value=[netease],
        ), patch(
            "ktv_pipeline.lyrics.search_qq_candidates",
            return_value=[qq],
        ), patch(
            "ktv_pipeline.lyrics._search_lrclib",
            side_effect=RuntimeError("LRCLIB offline"),
        ):
            result = search_lyric_candidates(
                keyword="月亮代表我的心 邓丽君",
                title="月亮代表我的心",
                artist="邓丽君",
            )
        self.assertEqual([row["source"] for row in result["candidates"]], ["netease", "qq"])
        self.assertEqual(result["candidates"][0]["provider"], "网易云音乐")
        self.assertTrue(any("LRCLIB" in error for error in result["errors"]))

    def test_direct_netease_candidate_returns_editable_raw_lyric(self):
        candidate = Candidate("1847408145", "月亮代表我的心", "邓丽君", 208.8, 0)

        def fake_json(url, **_kwargs):
            self.assertIn("/lyric?", url)
            return {
                "lrc": {
                    "lyric": "[00:12.42]你问我爱你有多深\n[00:18.38]我爱你有几分\n"
                }
            }

        with patch("ktv_pipeline.lyric_providers._get_json", side_effect=fake_json):
            result = fetch_netease_candidate(candidate)
        self.assertIsNotNone(result)
        self.assertEqual(result["lines"], ["你问我爱你有多深", "我爱你有几分"])
        self.assertIn("[00:12.42]", result["raw"])

    def test_fetch_selected_candidate_uses_requested_provider(self):
        expected = {
            "provider": "QQ音乐",
            "lines": ["你问我爱你有多深"],
            "raw": "[00:12.42]你问我爱你有多深",
        }
        with patch("ktv_pipeline.lyrics.fetch_qq_candidate", return_value=expected) as fetch:
            result = fetch_lyric_candidate(
                source="qq",
                provider_id="003nYgF01aN0yF",
                title="月亮代表我的心",
                artist="邓丽君",
            )
        self.assertEqual(result["provider"], "QQ音乐")
        fetch.assert_called_once()
        self.assertEqual(fetch.call_args.args[0].provider_id, "003nYgF01aN0yF")


if __name__ == "__main__":
    unittest.main()
