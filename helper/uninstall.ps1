# Removes the MP3ayri Download Helper (Windows). yt-dlp itself is left installed;
# remove it with:  python -m pip uninstall yt-dlp
$HostName = 'mp3ayri_helper'
Remove-Item -Force -ErrorAction SilentlyContinue -Path "HKCU:\Software\Mozilla\NativeMessagingHosts\$HostName"
Remove-Item -Recurse -Force -ErrorAction SilentlyContinue -Path (Join-Path $env:LOCALAPPDATA 'MP3ayri\helper')
Write-Host 'MP3ayri Download Helper removed.'
