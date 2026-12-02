from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from ktv_pipeline.download import DownloadError, stage_local_video


class LocalSourceTest(unittest.TestCase):
    def test_copies_library_video_into_job_workdir(self):
        with tempfile.TemporaryDirectory() as root:
            root_path = Path(root)
            source = root_path / "歌手《歌名》.mp4"
            source.write_bytes(b"video" * 2048)
            work = root_path / "work"

            result = stage_local_video(str(source), work)

            target = work / "source.mp4"
            self.assertTrue(target.is_file())
            self.assertEqual(target.read_bytes(), source.read_bytes())
            self.assertEqual(result["provider"], "local")
            self.assertEqual(result["title"], source.stem)

    def test_missing_library_video_has_clear_error(self):
        with tempfile.TemporaryDirectory() as root:
            missing = Path(root) / "missing.mp4"
            with self.assertRaisesRegex(DownloadError, "本地曲库视频不存在"):
                stage_local_video(str(missing), Path(root) / "work")


if __name__ == "__main__":
    unittest.main()
