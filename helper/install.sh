#!/bin/sh
# MP3ayri Download Helper - macOS / Linux setup (per user, no admin rights).
#   sh MP3ayri-Helper-Setup.sh       (or: sh install.sh from the installer .zip)
#
# Installs into ~/.local/share/mp3ayri/helper:
#   * the helper (a Python 3 script)
#   * yt-dlp: the official standalone build, checked against its published SHA-256
#   * ffmpeg + ffprobe, unless they are already installed, also checked:
#       macOS: builds from ffmpeg.martin-riedl.de (Apple Silicon or Intel)
#       Linux: yt-dlp's FFmpeg builds (github.com/yt-dlp/FFmpeg-Builds)
# and registers the helper with Firefox. Run it again at any time to repair.
# Plain ASCII on purpose.
set -e
HOST_NAME=mp3ayri_helper
EXT_ID=mp3ayri@mp3ayri.app
SRC=${SRC:-$(cd "$(dirname "$0")" && pwd)}
TARGET="$HOME/.local/share/mp3ayri/helper"
YTDLP_URL=https://github.com/yt-dlp/yt-dlp/releases/latest/download/
FFBUILDS_URL=https://github.com/yt-dlp/FFmpeg-Builds/releases/latest/download/
RIEDL_URL=https://ffmpeg.martin-riedl.de/redirect/latest/macos
OS=$(uname -s)
ARCH=$(uname -m)
YTDLP_FILE=
FF_TAR=
case "$OS" in
  Darwin)
    MANIFEST_DIR="$HOME/Library/Application Support/Mozilla/NativeMessagingHosts"
    YTDLP_FILE=yt-dlp_macos
    case "$ARCH" in arm64) FF_ARCH=arm64 ;; *) FF_ARCH=amd64 ;; esac ;;
  Linux)
    MANIFEST_DIR="$HOME/.mozilla/native-messaging-hosts"
    case "$ARCH" in
      x86_64|amd64) YTDLP_FILE=yt-dlp_linux; FF_TAR=ffmpeg-master-latest-linux64-gpl ;;
      aarch64|arm64) YTDLP_FILE=yt-dlp_linux_aarch64; FF_TAR=ffmpeg-master-latest-linuxarm64-gpl ;;
    esac ;;
  *) echo "This setup is for macOS and Linux (found: $OS)."; exit 1 ;;
esac

TMP=$(mktemp -d)
trap 'rm -rf "$TMP" ${SETUP_TMP:+"$SETUP_TMP"}' EXIT

fail() {
  echo
  echo "Setup failed: $*"
  exit 1
}

fetch() { # url file
  if command -v curl >/dev/null 2>&1; then
    curl -fL --retry 3 --progress-bar -o "$2" "$1" || fail "could not download $1. Check your internet connection and run the setup again."
  else
    wget -q --show-progress -O "$2" "$1" || fail "could not download $1. Check your internet connection and run the setup again."
  fi
}

sha256() {
  if command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | cut -d' ' -f1; else sha256sum "$1" | cut -d' ' -f1; fi
}

verify() { # file expected-sha256
  [ -n "$2" ] || fail "no published checksum for $(basename "$1")."
  [ "$(sha256 "$1")" = "$2" ] || fail "checksum mismatch for $(basename "$1"). The download was corrupted or altered, so it was not installed."
}

runs() { # Can this program start? On macOS, re-sign it locally once if needed.
  "$1" -version >/dev/null 2>&1 && return 0
  [ "$OS" = Darwin ] && command -v codesign >/dev/null 2>&1 && codesign --force --sign - "$1" >/dev/null 2>&1 && "$1" -version >/dev/null 2>&1
}

echo "MP3ayri Download Helper setup"
echo "========================================"

# 1. Python 3 (runs the helper itself)
echo "[1/4] Checking Python 3"
PY=$(command -v python3 || true)
if [ -z "$PY" ] || ! "$PY" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)' >/dev/null 2>&1; then
  if [ "$OS" = Darwin ]; then
    xcode-select --install >/dev/null 2>&1 || true
    fail "Python 3 is needed. macOS is offering to install it now (\"Command Line Developer Tools\"): click Install, wait until it finishes, then run this same command again."
  fi
  fail "Python 3.9 or newer is needed. Install it (Debian/Ubuntu: sudo apt install python3, Fedora: sudo dnf install python3), then run this setup again."
fi
echo "      $("$PY" --version 2>&1) ($PY)"

mkdir -p "$TARGET" "$MANIFEST_DIR"

# 2. yt-dlp (standalone build that updates itself)
if [ -n "$YTDLP_FILE" ]; then
  echo "[2/4] Downloading yt-dlp (checked against its SHA-256)"
  fetch "${YTDLP_URL}SHA2-256SUMS" "$TMP/yt-dlp.sums"
  fetch "$YTDLP_URL$YTDLP_FILE" "$TMP/yt-dlp"
  verify "$TMP/yt-dlp" "$(awk -v f="$YTDLP_FILE" '$2 == f { print $1 }' "$TMP/yt-dlp.sums")"
  chmod +x "$TMP/yt-dlp"
  mv -f "$TMP/yt-dlp" "$TARGET/yt-dlp"
  echo "      yt-dlp $("$TARGET/yt-dlp" --version 2>/dev/null || echo installed)"
else
  echo "[2/4] Installing yt-dlp with pip (no standalone build for $ARCH)"
  "$PY" -m pip install --user --upgrade --quiet yt-dlp || "$PY" -m pip install --user --upgrade --quiet --break-system-packages yt-dlp \
    || fail "yt-dlp could not be installed with pip."
  echo "      yt-dlp $("$PY" -m yt_dlp --version)"
fi

# 3. ffmpeg + ffprobe (join video and audio, make MP3s)
FF="$TARGET/ffmpeg"
SYSTEM_FF=
for d in /opt/homebrew/bin /usr/local/bin /opt/local/bin /usr/bin; do
  if [ -x "$d/ffmpeg" ] && [ -x "$d/ffprobe" ]; then SYSTEM_FF=$d; break; fi
done
if [ -x "$FF/ffmpeg" ] && [ -x "$FF/ffprobe" ] && runs "$FF/ffmpeg"; then
  echo "[3/4] ffmpeg already installed"
elif [ -n "$SYSTEM_FF" ]; then
  echo "[3/4] Using ffmpeg found on this computer: $SYSTEM_FF/ffmpeg"
elif [ "$OS" = Darwin ] || [ -n "$FF_TAR" ]; then
  echo "[3/4] Downloading ffmpeg (checked against its SHA-256)"
  mkdir -p "$TMP/ff" "$FF"
  if [ "$OS" = Darwin ]; then
    for tool in ffmpeg ffprobe; do
      # The "latest" link redirects to a versioned file; its checksum sits next to it.
      url=$(curl -fsS -o /dev/null -w '%{redirect_url}' "$RIEDL_URL/$FF_ARCH/release/$tool.zip") || url=
      [ -n "$url" ] || fail "could not find the latest $tool build. Check your internet connection and run the setup again."
      fetch "$url.sha256" "$TMP/$tool.sha256"
      fetch "$url" "$TMP/$tool.zip"
      verify "$TMP/$tool.zip" "$(cut -d' ' -f1 "$TMP/$tool.sha256")"
      unzip -o -q "$TMP/$tool.zip" -d "$TMP/ff"
    done
    BIN="$TMP/ff"
  else
    fetch "${FFBUILDS_URL}checksums.sha256" "$TMP/ff.sums"
    fetch "$FFBUILDS_URL$FF_TAR.tar.xz" "$TMP/ff.tar.xz"
    verify "$TMP/ff.tar.xz" "$(awk -v f="$FF_TAR.tar.xz" '$2 == f { print $1 }' "$TMP/ff.sums")"
    tar -xJf "$TMP/ff.tar.xz" -C "$TMP/ff"
    BIN="$TMP/ff/$FF_TAR/bin"
  fi
  [ -f "$BIN/ffmpeg" ] && [ -f "$BIN/ffprobe" ] || fail "ffmpeg was not found in the download."
  chmod +x "$BIN/ffmpeg" "$BIN/ffprobe"
  mv -f "$BIN/ffmpeg" "$BIN/ffprobe" "$FF/"
  runs "$FF/ffmpeg" && runs "$FF/ffprobe" || fail "the downloaded ffmpeg does not start on this computer. Install ffmpeg yourself ($([ "$OS" = Darwin ] && echo "brew install ffmpeg" || echo "for example sudo apt install ffmpeg")), then run this setup again."
  echo "      ffmpeg installed"
else
  echo "[3/4] ffmpeg NOT found: install it (for example sudo apt install ffmpeg), then run this setup again."
fi

# 4. The helper, registered with Firefox
echo "[4/4] Registering with Firefox"
cp "$SRC"/mp3ayri_helper.py "$SRC"/helper_*.py "$TARGET/"
[ -f "$SRC/uninstall.sh" ] && cp "$SRC/uninstall.sh" "$TARGET/"
cat > "$TARGET/mp3ayri_helper.sh" <<EOF
#!/bin/sh
exec "$PY" -u "$TARGET/mp3ayri_helper.py" "\$@"
EOF
chmod +x "$TARGET/mp3ayri_helper.sh"
cat > "$MANIFEST_DIR/$HOST_NAME.json" <<EOF
{
  "name": "$HOST_NAME",
  "description": "MP3ayri Download Helper (yt-dlp)",
  "path": "$TARGET/mp3ayri_helper.sh",
  "type": "stdio",
  "allowed_extensions": ["$EXT_ID"]
}
EOF

echo
echo "Done! MP3ayri can now download videos and MP3s quickly."
echo "In Firefox: MP3ayri updates by itself, or open Settings > Download helper and click Check."
echo "To remove it later: sh \"$TARGET/uninstall.sh\""
