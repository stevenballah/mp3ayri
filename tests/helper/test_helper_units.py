"""Unit tests for the MP3ayri Download Helper (no network).
Run:  python -m unittest discover -s tests/helper -p "test_*.py"
"""
import hashlib
import io
import json
import os
import sys
import tempfile
import time
import unittest
import zipfile
from types import SimpleNamespace
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "..", "helper"))

import helper_formats  # noqa: E402
import helper_setup  # noqa: E402
from helper_updater import Updater  # noqa: E402


def fmt(fid, height=None, fps=None, vcodec="none", acodec="none", ext="mp4", size=None, tbr=None, dr="SDR", abr=None):
    return {"format_id": fid, "height": height, "width": int(height * 16 / 9) if height else None, "fps": fps, "vcodec": vcodec,
            "acodec": acodec, "ext": ext, "filesize": size, "tbr": tbr, "dynamic_range": dr, "abr": abr}


YOUTUBE_LIKE = {
    "duration": 600,
    "formats": [
        fmt("140", acodec="mp4a.40.2", ext="m4a", size=9_700_000, abr=129),
        fmt("251", acodec="opus", ext="webm", size=9_000_000, abr=135),
        fmt("137", 1080, 30, "avc1.640028", size=150_000_000),
        fmt("299", 1080, 60, "avc1.64002a", size=220_000_000),
        fmt("303", 1080, 60, "vp09.00.41.08", ext="webm", size=160_000_000),
        fmt("308", 1440, 60, "vp09.00.51.08", ext="webm", size=400_000_000),
        fmt("400", 1440, 60, "av01.0.12M.08", size=380_000_000),
        fmt("337", 2160, 60, "vp09.02.51.10", ext="webm", size=900_000_000, dr="HDR"),
        fmt("136", 720, 30, "avc1.4d401f", tbr=1500),
        fmt("18", 360, 30, "avc1.42001E", acodec="mp4a.40.2", size=20_000_000),
    ],
}


class FormatsTest(unittest.TestCase):
    def test_qualities_mirror_the_download_selection(self):
        s = helper_formats.summarize(YOUTUBE_LIKE)
        self.assertEqual(s["heights"], [2160, 1440, 1080, 720, 360])
        q = {x["height"]: x for x in s["qualities"]}
        # 1080: highest fps first (60), then H.264 preferred over VP9
        self.assertEqual((q[1080]["fps"], q[1080]["codec"]), (60, "H.264"))
        self.assertEqual(q[1080]["size"], 220_000_000 + 9_700_000)  # + best (m4a) audio
        # 1440: no H.264 -> VP9 before AV1
        self.assertEqual(q[1440]["codec"], "VP9")
        self.assertTrue(q[2160]["hdr"])
        # size estimated from bitrate when filesize is missing
        self.assertEqual(q[720]["size"], int(1500 * 1000 / 8 * 600) + 9_700_000)
        # muxed format: audio already included
        self.assertEqual(q[360]["size"], 20_000_000)
        self.assertEqual(helper_formats.quality_label(q[2160]), "4K60")
        self.assertEqual(helper_formats.quality_label(q[720]), "720p")
        self.assertEqual(s["audio"]["ext"], "m4a")

    def test_single_file_and_audio_only(self):
        single = {"url": "https://x/y.mp4", "height": 480, "vcodec": "avc1", "acodec": "mp4a", "duration": 10}
        self.assertEqual(helper_formats.summarize(single)["heights"], [480])
        audio_only = {"formats": [fmt("a", acodec="opus", ext="webm", size=100)]}
        s = helper_formats.summarize(audio_only)
        self.assertEqual(s["heights"], [])
        self.assertTrue(s["hasAudio"])


class UpdaterTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.calls = []

        def fake_run(args, timeout=0):
            self.calls.append(args)
            return SimpleNamespace(returncode=0, stdout="Updated yt-dlp to stable@2099.01.01", stderr="")

        self.up = Updater(os.path.join(self.dir, "state.json"), fake_run)

    def test_standalone_exe_uses_self_update(self):
        ok, msg = self.up.update(["yt-dlp.exe"], None, True)
        self.assertTrue(ok)
        self.assertEqual(self.calls[-1], ["yt-dlp.exe", "-U"])
        self.up.update(["yt-dlp.exe"], "nightly", True)
        self.assertEqual(self.calls[-1], ["yt-dlp.exe", "--update-to", "nightly"])
        self.assertEqual(self.up.info()["channel"], "nightly")
        # state persists
        again = Updater(os.path.join(self.dir, "state.json"), lambda *a, **k: None)
        self.assertEqual(again.info()["channel"], "nightly")

    def test_pip_install_uses_pip(self):
        self.up.update(["python", "-m", "yt_dlp"], "stable", False)
        self.assertEqual(self.calls[-1][:4], ["python", "-m", "pip", "install"])
        self.assertIn("yt-dlp", self.calls[-1])
        self.up.update(["python", "-m", "yt_dlp"], "nightly", False)
        self.assertIn("--pre", self.calls[-1])

    def test_daily_check_is_due_only_after_24h(self):
        self.assertTrue(self.up.due())
        self.up.update(["yt-dlp.exe"], None, True)
        self.assertFalse(self.up.due())
        self.up.state["lastCheck"] = time.time() - 25 * 3600
        self.assertTrue(self.up.due())

    def test_repair_plan_only_for_site_change_errors_and_rate_limited(self):
        self.assertEqual(self.up.repair_plan("HTTP Error 404: Not Found"), [])
        self.assertEqual(self.up.repair_plan("Video unavailable. This video is private"), [])
        self.assertEqual(self.up.repair_plan("ERROR: [youtube] abc: Sign in to confirm you're not a bot"), ["stable", "nightly"])
        self.assertEqual(self.up.repair_plan("Unable to extract nsig function"), [], "cooldown after a repair")

    def test_failed_update_is_reported(self):
        up = Updater(os.path.join(self.dir, "s2.json"), lambda a, timeout=0: SimpleNamespace(returncode=1, stdout="", stderr="ERROR: network"))
        ok, msg = up.update(["yt-dlp.exe"], None, True)
        self.assertFalse(ok)
        self.assertIn("network", msg)


class SetupTest(unittest.TestCase):
    def test_checksum_lookup(self):
        sums = "aaa  yt-dlp\nbbb  yt-dlp.exe\nccc *yt-dlp_x86.exe\n"
        self.assertEqual(helper_setup.expected_sha256(sums, "yt-dlp.exe"), "bbb")
        self.assertEqual(helper_setup.expected_sha256(sums, "yt-dlp_x86.exe"), "ccc")
        self.assertIsNone(helper_setup.expected_sha256(sums, "missing.exe"))

    def test_verified_download_rejects_tampered_files(self):
        good = b"real yt-dlp"
        files = {"SUMS": f"{hashlib.sha256(good).hexdigest()}  tool.exe\n".encode(), "tool.exe": good}
        with mock.patch.object(helper_setup, "fetch", side_effect=lambda url, timeout=0: files[url.rsplit("/", 1)[1]]):
            self.assertEqual(helper_setup.verified_download("https://x/", "tool.exe", "SUMS"), good)
        files["tool.exe"] = b"evil"
        with mock.patch.object(helper_setup, "fetch", side_effect=lambda url, timeout=0: files[url.rsplit("/", 1)[1]]):
            with self.assertRaises(RuntimeError):
                helper_setup.verified_download("https://x/", "tool.exe", "SUMS")

    def test_extract_ffmpeg(self):
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as z:
            z.writestr("ffmpeg-master/bin/ffmpeg.exe", b"FF")
            z.writestr("ffmpeg-master/bin/ffprobe.exe", b"FP")
            z.writestr("ffmpeg-master/doc/readme.txt", b"x")
        out = tempfile.mkdtemp()
        helper_setup.extract_ffmpeg(buf.getvalue(), out)
        self.assertEqual(sorted(os.listdir(out)), ["ffmpeg.exe", "ffprobe.exe"])

    def test_offline_install_writes_firefox_manifest(self):
        target = tempfile.mkdtemp()
        code = helper_setup.install(target=target, register=False, download=False, pause=False)
        self.assertEqual(code, 0)
        manifest = json.load(open(os.path.join(target, "mp3ayri_helper.json"), encoding="utf-8"))
        self.assertEqual(manifest["name"], "mp3ayri_helper")
        self.assertEqual(manifest["type"], "stdio")
        self.assertEqual(manifest["allowed_extensions"], ["mp3ayri@mp3ayri.app"])
        self.assertTrue(manifest["path"].endswith("mp3ayri-helper.exe"))

    def test_registry_paths(self):
        self.assertEqual(helper_setup.HOST_KEY, "Software\\Mozilla\\NativeMessagingHosts\\mp3ayri_helper")
        self.assertTrue(helper_setup.UNINSTALL_KEY.endswith("\\Uninstall\\MP3ayriHelper"))


class DispatchTest(unittest.TestCase):
    def test_started_by_firefox_runs_the_helper_not_the_installer(self):
        import mp3ayri_helper as h

        with mock.patch.object(h, "serve") as serve, mock.patch.object(h, "FROZEN", True), mock.patch.object(h, "IS_WINDOWS", True):
            h.main(["C:\\x\\mp3ayri_helper.json", "mp3ayri@mp3ayri.app"])
            serve.assert_called_once()
        with mock.patch.object(h, "serve") as serve, mock.patch.object(h, "FROZEN", True), mock.patch.object(h, "IS_WINDOWS", True), \
                mock.patch("helper_setup.install", return_value=0) as inst:
            h.main([])  # double-clicked
            inst.assert_called_once()
            serve.assert_not_called()

    def test_validation(self):
        import mp3ayri_helper as h

        self.assertTrue(h.valid_height(1080) and h.valid_height(1920) and h.valid_height(None))
        self.assertFalse(h.valid_height(True) or h.valid_height(50) or h.valid_height("1080"))
        self.assertFalse(h.valid_url("--exec calc") or h.valid_url("file:///c:/x") or h.valid_url("https://a b"))


if __name__ == "__main__":
    unittest.main()
