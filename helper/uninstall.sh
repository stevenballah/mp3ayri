#!/bin/sh
# Removes the MP3ayri Download Helper (macOS / Linux), including the yt-dlp and
# ffmpeg copies the setup installed. A yt-dlp installed with pip by older
# versions of the setup is left in place.
rm -rf "$HOME/.local/share/mp3ayri/helper"
rm -f "$HOME/Library/Application Support/Mozilla/NativeMessagingHosts/mp3ayri_helper.json" "$HOME/.mozilla/native-messaging-hosts/mp3ayri_helper.json"
echo "MP3ayri Download Helper removed."
