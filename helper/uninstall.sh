#!/bin/sh
# Removes the MP3ayri Download Helper (macOS / Linux). yt-dlp is left installed.
rm -rf "$HOME/.local/share/mp3ayri/helper"
rm -f "$HOME/Library/Application Support/Mozilla/NativeMessagingHosts/mp3ayri_helper.json" "$HOME/.mozilla/native-messaging-hosts/mp3ayri_helper.json"
echo "MP3ayri Download Helper removed."
