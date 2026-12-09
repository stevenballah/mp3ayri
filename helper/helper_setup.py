"""
Windows installer / uninstaller for the MP3ayri Download Helper.

MP3ayri-Helper-Setup.exe is the helper itself (built with PyInstaller). When
you double-click it, it installs; when Firefox starts it, it is the helper.

Install (per user, no admin rights):
  1. Copy itself to %LOCALAPPDATA%\\MP3ayri\\Helper\\mp3ayri-helper.exe
  2. Download the official standalone yt-dlp.exe from GitHub and verify its
     SHA-256 against the release's SHA2-256SUMS file
  3. Use ffmpeg from PATH, or download yt-dlp's recommended FFmpeg build
     (also verified with its published checksum)
  4. Write the Firefox native-messaging manifest and register it under
     HKCU\\Software\\Mozilla\\NativeMessagingHosts\\mp3ayri_helper
  5. Add an "MP3ayri Download Helper" entry to Settings > Apps (uninstall)
Plain ASCII on purpose.
"""
import hashlib
import io
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.request
import zipfile

HOST_NAME = "mp3ayri_helper"
EXTENSION_ID = "mp3ayri@mp3ayri.app"
APP_NAME = "MP3ayri Download Helper"
PUBLISHER = "MP3ayri"
UNINSTALL_KEY = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\MP3ayriHelper"
YTDLP_RELEASE = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/"
FFMPEG_RELEASE = "https://github.com/yt-dlp/FFmpeg-Builds/releases/latest/download/"
FFMPEG_ZIP = "ffmpeg-master-latest-win64-gpl.zip"
USER_AGENT = "MP3ayri-Helper-Setup"
HOST_KEY = "Software\\Mozilla\\NativeMessagingHosts\\" + HOST_NAME


def install_dir():
    return os.path.join(os.environ.get("LOCALAPPDATA") or os.path.expanduser("~"), "MP3ayri", "Helper")


def say(text=""):
    print(text, flush=True)


# --------------------------------------------------------------- downloads
def fetch(url, timeout=60):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as res:
        total = int(res.headers.get("Content-Length") or 0)
        buf = io.BytesIO()
        last = 0
        while True:
            chunk = res.read(256 * 1024)
            if not chunk:
                break
            buf.write(chunk)
            if total and time.time() - last > 0.5:
                last = time.time()
                print(f"\r    {buf.tell() * 100 // total:3d}%  ({buf.tell() // 1048576} of {total // 1048576} MB)", end="", flush=True)
        if total:
            print("\r    100%" + " " * 30, flush=True)
        return buf.getvalue()


def expected_sha256(sums_text, filename):
    for line in sums_text.splitlines():
        parts = line.strip().split()
        if len(parts) >= 2 and parts[-1].lstrip("*") == filename:
            return parts[0].lower()
    return None


def verified_download(base_url, filename, sums_name):
    """Download base_url+filename and check it against base_url+sums_name."""
    sums = fetch(base_url + sums_name, timeout=30).decode("utf-8", "replace")
    want = expected_sha256(sums, filename)
    if not want:
        raise RuntimeError(f"No published checksum for {filename}")
    data = fetch(base_url + filename, timeout=600)
    got = hashlib.sha256(data).hexdigest()
    if got != want:
        raise RuntimeError(f"Checksum mismatch for {filename} (download corrupted or tampered with)")
    return data


# --------------------------------------------------------------- registry
def reg_set(path, values):
    import winreg

    key = winreg.CreateKey(winreg.HKEY_CURRENT_USER, path)
    try:
        for name, value in values.items():
            if isinstance(value, int):
                winreg.SetValueEx(key, name, 0, winreg.REG_DWORD, value)
            else:
                winreg.SetValueEx(key, name, 0, winreg.REG_SZ, value)
    finally:
        winreg.CloseKey(key)


def reg_delete(path):
    import winreg

    try:
        winreg.DeleteKey(winreg.HKEY_CURRENT_USER, path)
    except OSError:
        pass


# --------------------------------------------------------------- install
def install(target=None, register=True, download=True, pause=True):
    target = os.path.normpath(target or install_dir())
    exe_name = "mp3ayri-helper.exe"
    try:
        say(f"{APP_NAME} setup")
        say("=" * 40)
        os.makedirs(target, exist_ok=True)

        # Remove files from the older script-based helper (same folder).
        for old in ("mp3ayri_helper.bat", "mp3ayri_helper.py", "helper_formats.py", "helper_updater.py", "helper_setup.py"):
            try:
                os.remove(os.path.join(target, old))
            except OSError:
                pass

        # 1. The helper itself.
        me = os.path.abspath(sys.executable if getattr(sys, "frozen", False) else __file__)
        dest = os.path.join(target, exe_name)
        if getattr(sys, "frozen", False) and os.path.normcase(me) != os.path.normcase(dest):
            say("[1/4] Installing the helper")
            replace_file(me, dest)
        else:
            say("[1/4] Helper already in place")

        # 2. yt-dlp (standalone, self-updating)
        ytdlp = os.path.join(target, "yt-dlp.exe")
        if download:
            say("[2/4] Downloading yt-dlp (verified with its SHA-256 checksum)")
            data = verified_download(YTDLP_RELEASE, "yt-dlp.exe", "SHA2-256SUMS")
            write_atomic(ytdlp, data)
        version = ""
        if os.path.isfile(ytdlp):
            version = run([ytdlp, "--version"]).strip()
        say(f"      yt-dlp {version or '(not installed)'}")

        # 3. ffmpeg
        ff_dir = os.path.join(target, "ffmpeg")
        system_ffmpeg = shutil.which("ffmpeg") and shutil.which("ffprobe")
        if system_ffmpeg:
            say(f"[3/4] Using ffmpeg found on this PC: {shutil.which('ffmpeg')}")
        elif os.path.isfile(os.path.join(ff_dir, "ffmpeg.exe")):
            say("[3/4] ffmpeg already installed")
        elif download:
            say("[3/4] Downloading ffmpeg (needed to join video + audio and make MP3s; about 140 MB)")
            data = verified_download(FFMPEG_RELEASE, FFMPEG_ZIP, "checksums.sha256")
            extract_ffmpeg(data, ff_dir)
            say("      ffmpeg installed")
        else:
            say("[3/4] ffmpeg not found (skipped)")

        # 4. Register with Firefox + Settings > Apps
        manifest_path = os.path.join(target, f"{HOST_NAME}.json")
        manifest = {
            "name": HOST_NAME,
            "description": APP_NAME + " (yt-dlp)",
            "path": dest,
            "type": "stdio",
            "allowed_extensions": [EXTENSION_ID],
        }
        with open(manifest_path, "w", encoding="utf-8") as fh:
            json.dump(manifest, fh, indent=2)
        if register:
            say("[4/4] Registering with Firefox")
            reg_set(HOST_KEY, {"": manifest_path})
            reg_set(UNINSTALL_KEY, {
                "DisplayName": APP_NAME,
                "DisplayVersion": helper_version(),
                "Publisher": PUBLISHER,
                "DisplayIcon": dest,
                "InstallLocation": target,
                "UninstallString": f'"{dest}" --uninstall',
                "QuietUninstallString": f'"{dest}" --uninstall --quiet',
                "NoModify": 1,
                "NoRepair": 1,
                "EstimatedSize": folder_size_kb(target),
            })
        else:
            say("[4/4] Registration skipped (--no-register)")

        # Mark yt-dlp as freshly updated.
        state = os.path.join(target, "update-state.json")
        with open(state, "w", encoding="utf-8") as fh:
            json.dump({"lastCheck": time.time(), "lastResult": f"Installed {version}", "channel": "stable"}, fh)

        say("")
        say("Done! MP3ayri can now download videos and MP3s quickly.")
        say("In Firefox: open MP3ayri > Settings > Download helper and click Check.")
        code = 0
    except Exception as err:
        say("")
        say(f"Setup failed: {err}")
        say("Check your internet connection and run the setup again.")
        code = 1
    if pause:
        pause_window()
    return code


def uninstall(target=None, quiet=False):
    target = os.path.normpath(target or install_dir())
    reg_delete(HOST_KEY)
    reg_delete(UNINSTALL_KEY)
    # The running exe cannot delete itself: remove the folder after we exit.
    if getattr(sys, "frozen", False) and os.path.normcase(os.path.dirname(sys.executable)) == os.path.normcase(target):
        subprocess.Popen(
            f'cmd /c ping 127.0.0.1 -n 3 > nul & rmdir /s /q "{target}"',
            shell=True,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    else:
        shutil.rmtree(target, ignore_errors=True)
    if not quiet:
        message_box(f"{APP_NAME} was removed.", APP_NAME)
    return 0


# --------------------------------------------------------------- utilities
def helper_version():
    try:
        from mp3ayri_helper import VERSION

        return VERSION
    except Exception:
        return "1.0.0"


def run(cmd):
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=60, stdin=subprocess.DEVNULL,
                           creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        return r.stdout or ""
    except Exception:
        return ""


def write_atomic(path, data):
    tmp = path + ".new"
    with open(tmp, "wb") as fh:
        fh.write(data)
    os.replace(tmp, path)


def replace_file(src, dest):
    # If an old helper is running (Firefox connected), move it aside first.
    if os.path.exists(dest):
        old = dest + ".old"
        try:
            if os.path.exists(old):
                os.remove(old)
        except OSError:
            pass
        try:
            os.replace(dest, old)
        except OSError:
            pass
    shutil.copy2(src, dest)


def extract_ffmpeg(zip_bytes, ff_dir):
    os.makedirs(ff_dir, exist_ok=True)
    with zipfile.ZipFile(io.BytesIO(zip_bytes)) as z:
        for name in z.namelist():
            base = os.path.basename(name)
            if base in ("ffmpeg.exe", "ffprobe.exe") and "/bin/" in name.replace("\\", "/"):
                write_atomic(os.path.join(ff_dir, base), z.read(name))
    if not os.path.isfile(os.path.join(ff_dir, "ffmpeg.exe")):
        raise RuntimeError("ffmpeg.exe was not found in the downloaded archive")


def folder_size_kb(path):
    total = 0
    for root, _, files in os.walk(path):
        for f in files:
            try:
                total += os.path.getsize(os.path.join(root, f))
            except OSError:
                pass
    return total // 1024


def message_box(text, title):
    try:
        import ctypes

        ctypes.windll.user32.MessageBoxW(None, text, title, 0x40)
    except Exception:
        say(text)


def pause_window():
    try:
        input("\nPress Enter to close this window...")
    except Exception:
        pass
