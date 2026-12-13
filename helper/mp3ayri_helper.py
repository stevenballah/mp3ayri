#!/usr/bin/env python3
"""
MP3ayri Download Helper: a Firefox native-messaging host (and, on Windows,
its own installer).

The MP3ayri extension hands it the URL of the page you are on; it runs
yt-dlp (https://github.com/yt-dlp/yt-dlp) to download the video and audio,
or to extract an MP3, and reports progress back. yt-dlp is kept up to date
automatically (see helper_updater.py).

How it is started
  * By Firefox (native messaging): arguments are the manifest path and the
    extension ID -> helper mode.
  * Double-clicked (MP3ayri-Helper-Setup.exe) or with --install -> install.
  * --uninstall, --update -> remove / update yt-dlp now.

Security model
  * Firefox only starts this program for the extension ID listed in the host
    manifest (allowed_extensions).
  * Only a fixed set of commands with validated values is accepted. The
    extension can never pass raw yt-dlp options, file paths or shell text;
    the URL always follows "--".
  * Files are written only into the user's Downloads folder (optionally an
    "MP3ayri" subfolder). open/show only act on media files there.

Protocol: 4-byte little-endian length + UTF-8 JSON, on stdin/stdout.
Plain ASCII on purpose.
"""
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import threading
import time

from helper_formats import summarize
from helper_updater import Updater

VERSION = "1.1.0"
EXTENSION_ID = "mp3ayri@mp3ayri.app"
MAX_MESSAGE = 1024 * 1024
URL_RE = re.compile(r"^https?://[^\s\"'<>]{1,4000}$", re.I)
BITRATES = {320, 256, 192, 128, 96}
PROGRESS_PREFIX = "[MP3AYRI-PROGRESS]"
FILE_PREFIX = "[MP3AYRI-FILE]"
IS_WINDOWS = os.name == "nt"
FROZEN = getattr(sys, "frozen", False)
MEDIA_EXTS = {".mp4", ".mkv", ".webm", ".mp3", ".m4a", ".opus", ".ogg", ".mov"}

write_lock = threading.Lock()
jobs = {}  # id -> subprocess.Popen
produced = set()
produced_lock = threading.Lock()


# --------------------------------------------------------------- messaging
def read_message():
    raw = sys.stdin.buffer.read(4)
    if len(raw) < 4:
        return None
    (length,) = struct.unpack("<I", raw)
    if length > MAX_MESSAGE:
        return None
    data = sys.stdin.buffer.read(length)
    try:
        return json.loads(data.decode("utf-8"))
    except Exception:
        return {}


def send(msg):
    data = json.dumps(msg).encode("utf-8")
    with write_lock:
        sys.stdout.buffer.write(struct.pack("<I", len(data)))
        sys.stdout.buffer.write(data)
        sys.stdout.buffer.flush()


# --------------------------------------------------------------- environment
def app_dir():
    """Folder of the installed helper (frozen exe) or of this script."""
    return os.path.dirname(os.path.abspath(sys.executable if FROZEN else __file__))


def downloads_dir():
    override = os.environ.get("MP3AYRI_HELPER_DOWNLOAD_DIR")  # automated tests only
    if override:
        return override
    if IS_WINDOWS:
        try:
            import ctypes
            import uuid
            from ctypes import wintypes

            class GUID(ctypes.Structure):
                _fields_ = [("Data1", wintypes.DWORD), ("Data2", wintypes.WORD), ("Data3", wintypes.WORD), ("Data4", ctypes.c_ubyte * 8)]

            u = uuid.UUID("{374DE290-123F-4565-9164-39C4925E467B}")  # FOLDERID_Downloads
            guid = GUID(u.fields[0], u.fields[1], u.fields[2], (ctypes.c_ubyte * 8).from_buffer_copy(u.bytes[8:]))
            path = ctypes.c_wchar_p()
            if ctypes.windll.shell32.SHGetKnownFolderPath(ctypes.byref(guid), 0, None, ctypes.byref(path)) == 0:
                result = path.value
                ctypes.windll.ole32.CoTaskMemFree(path)
                if result:
                    return result
        except Exception:
            pass
    else:
        try:
            out = subprocess.run(["xdg-user-dir", "DOWNLOAD"], capture_output=True, text=True, timeout=3, stdin=subprocess.DEVNULL)
            if out.returncode == 0 and out.stdout.strip() and out.stdout.strip() != os.path.expanduser("~"):
                return out.stdout.strip()
        except Exception:
            pass
    return os.path.join(os.path.expanduser("~"), "Downloads")


def ytdlp_command():
    """(command list, is_standalone_exe). Prefers the self-updating copy next to the helper."""
    dev = os.environ.get("MP3AYRI_DEV_YTDLP")  # developer/test override: JSON list
    if dev:
        try:
            cmd = json.loads(dev)
            if isinstance(cmd, list) and cmd:
                return [str(c) for c in cmd], False
        except Exception:
            pass
    here = app_dir()
    for name in ("yt-dlp.exe", "yt-dlp") if IS_WINDOWS else ("yt-dlp",):
        local = os.path.join(here, name)
        if os.path.isfile(local):
            return [local], True
    if not FROZEN:
        try:
            import yt_dlp  # noqa: F401

            return [sys.executable, "-m", "yt_dlp"], False
        except Exception:
            pass
    exe = find_tool("yt-dlp")
    return ([exe], True) if exe else (None, False)


# Firefox started from the Dock or a desktop menu has a short PATH without
# Homebrew/MacPorts, so look in their usual folders too.
EXTRA_BIN_DIRS = [] if IS_WINDOWS else ["/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin"]


def find_tool(name):
    found = shutil.which(name)
    if found:
        return found
    for d in EXTRA_BIN_DIRS:
        path = os.path.join(d, name)
        if os.path.isfile(path) and os.access(path, os.X_OK):
            return path
    return None


def ffmpeg_location():
    """Folder with ffmpeg/ffprobe (installer copy first), or None to use PATH."""
    exe = "ffmpeg.exe" if IS_WINDOWS else "ffmpeg"
    local = os.path.join(app_dir(), "ffmpeg")
    if os.path.isfile(os.path.join(local, exe)):
        return local
    if not shutil.which("ffmpeg"):
        found = find_tool("ffmpeg")
        if found:
            return os.path.dirname(found)
    return None


def has_ffmpeg():
    return bool(ffmpeg_location() or shutil.which("ffmpeg"))


def run_quiet(cmd, timeout=20):
    # stdin must never be inherited: it is Firefox's message pipe.
    kwargs = {"capture_output": True, "text": True, "timeout": timeout, "encoding": "utf-8", "errors": "replace", "stdin": subprocess.DEVNULL}
    if IS_WINDOWS:
        kwargs["creationflags"] = subprocess.CREATE_NO_WINDOW
    return subprocess.run(cmd, **kwargs)


def state_path():
    base = app_dir() if FROZEN else os.path.join(os.environ.get("LOCALAPPDATA") or os.path.expanduser("~/.local/share"), "MP3ayri", "Helper")
    return os.path.join(base, "update-state.json")


updater = Updater(state_path(), run_quiet)


def ytdlp_version():
    cmd, _ = ytdlp_command()
    if not cmd:
        return None
    try:
        return run_quiet(cmd + ["--version"]).stdout.strip() or None
    except Exception:
        return None


def hello():
    cmd, is_exe = ytdlp_command()
    updater.maybe_update_in_background(cmd, is_exe)
    return {
        "type": "hello",
        "version": VERSION,
        "ytdlp": ytdlp_version(),
        "ffmpeg": has_ffmpeg(),
        "downloadDir": downloads_dir(),
        "standalone": FROZEN,
        "update": updater.info(),
    }


# --------------------------------------------------------------- commands
def valid_url(url):
    return isinstance(url, str) and bool(URL_RE.match(url))


def valid_height(h):
    return h is None or (isinstance(h, int) and not isinstance(h, bool) and 100 <= h <= 8640)


def last_error(text):
    lines = [l.strip() for l in (text or "").splitlines() if l.strip()]
    errors = [l for l in lines if l.startswith("ERROR")]
    out = (errors[-1] if errors else (lines[-1] if lines else "yt-dlp failed.")).replace("ERROR: ", "")
    return out[:400]


def with_repair(attempt, notify=None):
    """Run attempt(); if it fails like an outdated yt-dlp, update and retry."""
    ok, result = attempt()
    if ok:
        return ok, result
    cmd, is_exe = ytdlp_command()
    for channel in updater.repair_plan(result if isinstance(result, str) else ""):
        if notify:
            notify(f"Updating yt-dlp ({channel})...")
        updated, _ = updater.update(cmd, channel, is_exe)
        if not updated:
            break
        ok, result = attempt()
        if ok:
            return ok, result
    return ok, result


def info(msg):
    url = msg.get("url")
    if not valid_url(url):
        return {"type": "error", "id": msg.get("id"), "code": "INVALID_REQUEST", "message": "Invalid URL."}
    cmd, _ = ytdlp_command()
    if not cmd:
        return {"type": "error", "id": msg.get("id"), "code": "HELPER_NO_YTDLP", "message": "yt-dlp is not installed."}
    updater.wait_idle()

    def attempt():
        c, _ = ytdlp_command()
        try:
            r = run_quiet(c + ["-J", "--no-playlist", "--no-warnings", "--", url], timeout=90)
        except subprocess.TimeoutExpired:
            return False, "Timed out reading the video details."
        if r.returncode != 0:
            return False, last_error(r.stderr)
        try:
            return True, json.loads(r.stdout)
        except Exception:
            return False, "Unexpected yt-dlp output."

    ok, data = with_repair(attempt)
    if not ok:
        return {"type": "error", "id": msg.get("id"), "code": "HELPER_FAILED", "message": data}
    summary = summarize(data)
    return {
        "type": "info",
        "id": msg.get("id"),
        "title": str(data.get("title") or "")[:300],
        "duration": data.get("duration") or 0,
        "uploader": str(data.get("uploader") or "")[:120],
        "thumbnail": data.get("thumbnail") or "",
        "extractor": data.get("extractor_key") or "",
        "heights": summary["heights"][:14],
        "qualities": summary["qualities"],
        "sizes": summary["sizes"],
        "audio": summary["audio"],
        "hasAudio": summary["hasAudio"],
        "isLive": bool(data.get("is_live")),
    }


def build_args(msg, out_dir):
    mode = msg.get("mode")
    args = [
        "--no-playlist", "--newline", "--progress", "--no-warnings", "--no-mtime",
        "--restrict-filenames", "--windows-filenames",
        "--progress-template", "download:" + PROGRESS_PREFIX + " %(info.format_id)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s",
        "--print", "after_move:" + FILE_PREFIX + " %(filepath)s",
        "--no-simulate",
        "-P", out_dir,
    ]
    loc = ffmpeg_location()
    if loc:
        args += ["--ffmpeg-location", loc]
    if mode == "mp3":
        bitrate = msg.get("bitrate")
        args += ["-f", "ba/b", "-x", "--audio-format", "mp3", "--audio-quality", f"{bitrate}K",
                 "--embed-metadata", "-o", f"%(title).150B_{bitrate}kbps.%(ext)s"]
    else:
        height = msg.get("height")
        # Best video up to the chosen height (highest frame rate), H.264 when
        # offered, plus the best audio, merged without re-encoding.
        sort = (f"res:{height}," if height else "res,") + "fps,vcodec:h264,acodec:m4a,ext:mp4:m4a"
        args += ["-f", "bv*+ba/b", "-S", sort, "--merge-output-format", "mp4/mkv", "--embed-metadata",
                 "-o", f"%(title).150B_{height}p.%(ext)s" if height else "%(title).150B.%(ext)s"]
    return args


def download(msg):
    job_id = msg.get("id")
    url = msg.get("url")
    mode = msg.get("mode")
    if not isinstance(job_id, str) or not re.match(r"^[A-Za-z0-9_-]{1,64}$", job_id):
        return send({"type": "error", "id": job_id, "code": "INVALID_REQUEST", "message": "Invalid job id."})
    if not valid_url(url) or mode not in ("video", "mp3"):
        return send({"type": "error", "id": job_id, "code": "INVALID_REQUEST", "message": "Invalid request."})
    if mode == "mp3" and msg.get("bitrate") not in BITRATES:
        return send({"type": "error", "id": job_id, "code": "INVALID_REQUEST", "message": "Invalid bitrate."})
    if mode == "video" and not valid_height(msg.get("height")):
        return send({"type": "error", "id": job_id, "code": "INVALID_REQUEST", "message": "Invalid quality."})
    if not ytdlp_command()[0]:
        return send({"type": "error", "id": job_id, "code": "HELPER_NO_YTDLP", "message": "yt-dlp is not installed."})

    out_dir = downloads_dir()
    if msg.get("subfolder") is True:
        out_dir = os.path.join(out_dir, "MP3ayri")
    os.makedirs(out_dir, exist_ok=True)
    started_at = time.time()
    send({"type": "started", "id": job_id, "dir": out_dir})

    if updater.lock.locked():
        send({"type": "stage", "id": job_id, "stage": "Updating yt-dlp..."})
    updater.wait_idle()

    state = {"cancelled": False}

    def attempt():
        cmd, _ = ytdlp_command()
        return run_download(job_id, cmd + build_args(msg, out_dir) + ["--", url], state)

    ok, result = with_repair(attempt, notify=lambda text: send({"type": "stage", "id": job_id, "stage": text}))
    jobs.pop(job_id, None)
    if ok:
        path = os.path.abspath(result)
        with produced_lock:
            produced.add(os.path.realpath(path))
        send({"type": "done", "id": job_id, "file": path, "name": os.path.basename(path), "size": os.path.getsize(path)})
    elif state["cancelled"]:
        remove_partials(out_dir, started_at)
        send({"type": "cancelled", "id": job_id})
    else:
        send({"type": "error", "id": job_id, "code": "HELPER_FAILED", "message": result})


def run_download(job_id, full_cmd, state):
    """One yt-dlp run. Returns (True, final_path) or (False, error_text)."""
    if state["cancelled"]:
        return False, "Cancelled"
    popen_kwargs = {"stdout": subprocess.PIPE, "stderr": subprocess.STDOUT, "stdin": subprocess.DEVNULL}
    if IS_WINDOWS:
        popen_kwargs["creationflags"] = subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP
    else:
        popen_kwargs["start_new_session"] = True
    try:
        proc = subprocess.Popen(full_cmd, **popen_kwargs)
    except Exception as err:
        return False, str(err)[:300]
    proc._mp3ayri_state = state
    jobs[job_id] = proc
    recent = []
    final_file = None
    part = 0
    last_format = None
    for raw in iter(proc.stdout.readline, b""):
        line = raw.decode("utf-8", "replace").strip()
        if line.startswith(PROGRESS_PREFIX):
            fields = line[len(PROGRESS_PREFIX):].strip().split("|")
            if len(fields) == 6:
                fmt, done, total, estimate, speed, eta = fields
                if last_format is not None and fmt != last_format:
                    part += 1
                last_format = fmt
                send({"type": "progress", "id": job_id, "downloaded": num(done), "total": num(total) or num(estimate),
                      "speed": num(speed), "eta": num(eta), "part": part})
            continue
        if line.startswith(FILE_PREFIX):
            final_file = line[len(FILE_PREFIX):].strip()
            continue
        if line:
            recent.append(line)
            del recent[:-40]
        if line.startswith("[Merger]") or line.startswith("[ExtractAudio]") or line.startswith("[VideoConvertor]"):
            send({"type": "stage", "id": job_id, "stage": "Converting MP3..." if "ExtractAudio" in line else "Merging video and audio..."})
    proc.wait()
    if proc.returncode == 0 and final_file and os.path.isfile(final_file):
        return True, final_file
    if state["cancelled"]:
        return False, "Cancelled"
    return False, last_error("\n".join(recent))


def remove_partials(folder, since):
    """Delete yt-dlp temporary files left by a cancelled job."""
    time.sleep(0.5)  # let the killed processes release their files
    try:
        for name in os.listdir(folder):
            if not re.search(r"\.(part|ytdl|temp)(-Frag\d+)?$|\.part-Frag\d+", name):
                continue
            path = os.path.join(folder, name)
            try:
                if os.path.getmtime(path) >= since - 2:
                    os.remove(path)
            except OSError:
                pass
    except OSError:
        pass


def num(v):
    try:
        f = float(v)
        return f if f == f and f >= 0 else 0
    except Exception:
        return 0


def cancel(msg):
    proc = jobs.get(msg.get("id"))
    if not proc:
        return
    proc._mp3ayri_state["cancelled"] = True
    try:
        if IS_WINDOWS:
            run_quiet(["taskkill", "/T", "/F", "/PID", str(proc.pid)], timeout=10)
        else:
            import signal

            os.killpg(os.getpgid(proc.pid), signal.SIGTERM)
    except Exception:
        proc.kill()


def update_now(msg):
    cmd, is_exe = ytdlp_command()
    if not cmd:
        return {"type": "error", "id": msg.get("id"), "code": "HELPER_NO_YTDLP", "message": "yt-dlp is not installed."}
    channel = msg.get("channel") if msg.get("channel") in ("stable", "nightly") else None
    ok, text = updater.update(cmd, channel, is_exe)
    return {"type": "updated", "id": msg.get("id"), "ok": ok, "message": text, "ytdlp": ytdlp_version(), "update": updater.info()}


def may_reveal(path):
    """Only media files inside the Downloads folder (this helper's output area)."""
    if not isinstance(path, str) or not path:
        return False
    full = os.path.realpath(os.path.abspath(path))
    with produced_lock:
        if full in produced:
            return True
    base = os.path.realpath(downloads_dir())
    try:
        inside = os.path.commonpath([full, base]) == base
    except ValueError:  # different drives
        inside = False
    return inside and os.path.splitext(full)[1].lower() in MEDIA_EXTS


def reveal(msg, show):
    path = msg.get("file")
    if not may_reveal(path) or not os.path.isfile(path):
        return {"type": "error", "id": msg.get("id"), "code": "INVALID_REQUEST", "message": "File not available."}
    try:
        if IS_WINDOWS:
            if show:
                subprocess.Popen(["explorer", "/select,", os.path.normpath(path)])
            else:
                os.startfile(path)  # noqa: S606 (opens with the default app)
        elif sys.platform == "darwin":
            subprocess.Popen(["open", "-R", path] if show else ["open", path])
        else:
            subprocess.Popen(["xdg-open", os.path.dirname(path) if show else path])
        return {"type": "ok", "id": msg.get("id")}
    except Exception as err:
        return {"type": "error", "id": msg.get("id"), "code": "HELPER_FAILED", "message": str(err)[:200]}


def serve():
    while True:
        msg = read_message()
        if msg is None:
            break
        if not isinstance(msg, dict):
            continue
        kind = msg.get("type")
        if kind == "hello":
            reply = hello()
            reply["id"] = msg.get("id")
            send(reply)
        elif kind == "info":
            threading.Thread(target=lambda m=msg: send(info(m)), daemon=True).start()
        elif kind == "download":
            threading.Thread(target=download, args=(msg,), daemon=True).start()
        elif kind == "cancel":
            cancel(msg)
        elif kind == "update":
            threading.Thread(target=lambda m=msg: send(update_now(m)), daemon=True).start()
        elif kind in ("open", "show"):
            send(reveal(msg, kind == "show"))
        else:
            send({"type": "error", "id": msg.get("id"), "code": "INVALID_REQUEST", "message": "Unknown command."})
    # Firefox closed the connection: stop any running downloads.
    for job_id in list(jobs):
        cancel({"id": job_id})


def main(argv):
    flags = set(a.lower() for a in argv)
    if "--uninstall" in flags:
        import helper_setup

        return helper_setup.uninstall(quiet="--quiet" in flags)
    if "--update" in flags:
        cmd, is_exe = ytdlp_command()
        ok, text = updater.update(cmd, None, is_exe) if cmd else (False, "yt-dlp not installed")
        print(text)
        return 0 if ok else 1
    started_by_firefox = any(a == EXTENSION_ID or a.lower().endswith(".json") for a in argv)
    if "--install" in flags or (FROZEN and IS_WINDOWS and not started_by_firefox):
        import helper_setup

        return helper_setup.install(
            target=next((a.split("=", 1)[1] for a in argv if a.startswith("--prefix=")), None),
            register="--no-register" not in flags,
            download="--offline" not in flags,
            pause="--no-pause" not in flags,
        )
    serve()
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
