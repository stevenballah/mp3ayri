#!/bin/sh
# MP3ayri Download Helper - macOS / Linux installer (per user).
#   sh install.sh
set -e
HOST_NAME=mp3ayri_helper
EXT_ID=mp3ayri@mp3ayri.app
SRC=$(cd "$(dirname "$0")" && pwd)
TARGET="$HOME/.local/share/mp3ayri/helper"
case "$(uname -s)" in
  Darwin) MANIFEST_DIR="$HOME/Library/Application Support/Mozilla/NativeMessagingHosts" ;;
  *) MANIFEST_DIR="$HOME/.mozilla/native-messaging-hosts" ;;
esac

PY=$(command -v python3 || true)
[ -z "$PY" ] && { echo "Python 3 is required (python3 not found)."; exit 1; }
echo "Python:  $PY"
echo "Installing/updating yt-dlp..."
"$PY" -m pip install --user --upgrade --quiet yt-dlp || "$PY" -m pip install --user --upgrade --quiet --break-system-packages yt-dlp
echo "yt-dlp:  $("$PY" -m yt_dlp --version)"
command -v ffmpeg >/dev/null 2>&1 && echo "ffmpeg:  found" || echo "ffmpeg:  NOT found - install it (brew install ffmpeg / sudo apt install ffmpeg)"

mkdir -p "$TARGET" "$MANIFEST_DIR"
cp "$SRC"/mp3ayri_helper.py "$SRC"/helper_*.py "$TARGET/"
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
echo "Installed. Open MP3ayri in Firefox -> Settings -> Download helper -> Check."
