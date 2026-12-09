"""
Keeps yt-dlp current so site changes (YouTube especially) get fixed quickly.

* Routine check: at most once every UPDATE_INTERVAL (24 h), in the background.
* Repair: when a download fails with an error that usually means "the site
  changed", update to the latest stable release and retry once; if it still
  fails, switch to yt-dlp's nightly channel (fixes land there within hours)
  and retry once more.

Works for the standalone yt-dlp.exe installed by MP3ayri-Helper-Setup.exe
(yt-dlp -U / --update-to) and for pip installs (python -m pip install -U).
Plain ASCII on purpose.
"""
import json
import os
import re
import threading
import time

UPDATE_INTERVAL = 24 * 3600
REPAIR_COOLDOWN = 15 * 60

# Errors that typically mean yt-dlp needs an update (extractor out of date).
STALE_PATTERNS = re.compile(
    r"unable to extract|nsig extraction|signature extraction|sign in to confirm|"
    r"requested format is not available|http error 403|unsupported url|"
    r"player response|failed to parse|please report this issue|update yt-dlp|"
    r"no video formats found|unable to download api page|precondition check failed",
    re.I,
)


class Updater:
    def __init__(self, state_path, run_quiet):
        self.state_path = state_path
        self.run_quiet = run_quiet
        self.lock = threading.Lock()
        self.state = self._load()

    # ------------------------------------------------------------ state
    def _load(self):
        try:
            with open(self.state_path, "r", encoding="utf-8") as fh:
                data = json.load(fh)
                return data if isinstance(data, dict) else {}
        except Exception:
            return {}

    def _save(self):
        try:
            os.makedirs(os.path.dirname(self.state_path), exist_ok=True)
            with open(self.state_path, "w", encoding="utf-8") as fh:
                json.dump(self.state, fh)
        except Exception:
            pass

    def info(self):
        return {
            "lastCheck": self.state.get("lastCheck", 0),
            "lastResult": self.state.get("lastResult", ""),
            "channel": self.state.get("channel", "stable"),
        }

    # ------------------------------------------------------------ update
    def update(self, cmd, channel=None, is_exe=True):
        """Run one update. Returns (ok, message). Serialised by a lock."""
        with self.lock:
            channel = channel or self.state.get("channel", "stable")
            if is_exe:
                args = cmd + (["--update-to", channel] if channel != "stable" else ["-U"])
            else:
                # pip install: nightly builds are published as pre-releases.
                py = cmd[0]
                args = [py, "-m", "pip", "install", "--user", "--upgrade", "--disable-pip-version-check", "--quiet"]
                args += (["--pre"] if channel == "nightly" else []) + ["yt-dlp[default]" if channel == "nightly" else "yt-dlp"]
            try:
                r = self.run_quiet(args, timeout=300)
                out = ((r.stdout or "") + (r.stderr or "")).strip().splitlines()
                ok = r.returncode == 0
                msg = (out[-1] if out else ("Updated" if ok else "Update failed"))[:200]
            except Exception as err:  # network down, timeout
                ok, msg = False, str(err)[:200]
            self.state["lastCheck"] = time.time()
            self.state["lastResult"] = msg
            if ok:
                self.state["channel"] = channel
            self._save()
            return ok, msg

    def due(self):
        return time.time() - float(self.state.get("lastCheck", 0) or 0) > UPDATE_INTERVAL

    def maybe_update_in_background(self, cmd, is_exe):
        if not cmd or not self.due() or self.lock.locked():
            return False
        threading.Thread(target=self.update, args=(cmd, None, is_exe), daemon=True).start()
        return True

    def wait_idle(self, timeout=300):
        """Block until a running update finishes (downloads wait for it)."""
        if self.lock.acquire(timeout=timeout):
            self.lock.release()

    def repair_plan(self, error_text):
        """Which channels to try after a failure, in order ([] = do not retry)."""
        if not STALE_PATTERNS.search(error_text or ""):
            return []
        if time.time() - float(self.state.get("lastRepair", 0) or 0) < REPAIR_COOLDOWN:
            return []
        self.state["lastRepair"] = time.time()
        self._save()
        return ["stable", "nightly"] if self.state.get("channel", "stable") == "stable" else ["nightly"]
