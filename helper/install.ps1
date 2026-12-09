# MP3ayri Download Helper - Windows installer (per user, no admin rights needed).
#   Double-click install.cmd, or:
#   powershell -ExecutionPolicy Bypass -File install.ps1
# Installs to %LOCALAPPDATA%\MP3ayri\helper, registers the Firefox native
# messaging host for the current user, and installs/updates yt-dlp with pip.
# NOTE: keep this file plain ASCII. Windows PowerShell 5.1 misreads UTF-8
# files without a BOM.
$ErrorActionPreference = 'Stop'
$HostName = 'mp3ayri_helper'
$ExtensionId = 'mp3ayri@mp3ayri.app'
$Source = Split-Path -Parent $MyInvocation.MyCommand.Path
$Target = Join-Path $env:LOCALAPPDATA 'MP3ayri\helper'

Write-Host 'MP3ayri Download Helper setup' -ForegroundColor Magenta
Write-Host ''

# 0. The helper file must be next to this script (the ZIP must be extracted).
$HelperSource = Join-Path $Source 'mp3ayri_helper.py'
if (-not (Test-Path $HelperSource)) {
  Write-Host 'mp3ayri_helper.py was not found next to this installer.' -ForegroundColor Red
  Write-Host 'Please extract MP3ayri-helper.zip first (right-click the ZIP > Extract All...),' -ForegroundColor Red
  Write-Host 'then double-click install.cmd inside the extracted MP3ayri-helper folder.' -ForegroundColor Red
  exit 1
}

# 1. Python 3
$python = $null
foreach ($candidate in @('py', 'python', 'python3')) {
  $cmd = Get-Command $candidate -ErrorAction SilentlyContinue
  if (-not $cmd) { continue }
  if ($candidate -eq 'py') { $pyArgs = @('-3', '-c', 'import sys; print(sys.executable)') }
  else { $pyArgs = @('-c', 'import sys; print(sys.executable)') }
  try { $exe = (& $cmd.Source @pyArgs 2>$null | Select-Object -First 1) } catch { $exe = $null }
  if ($exe -and (Test-Path $exe) -and ($exe -notmatch 'WindowsApps')) { $python = $exe; break }
}
if (-not $python) {
  Write-Host 'Python 3 was not found.' -ForegroundColor Red
  Write-Host 'Install it from https://www.python.org/downloads/ (tick "Add python.exe to PATH") and run this again.' -ForegroundColor Red
  exit 1
}
Write-Host "Python:  $python"

# 2. yt-dlp
Write-Host 'Installing/updating yt-dlp...'
& $python -m pip install --user --upgrade --disable-pip-version-check --quiet yt-dlp
if ($LASTEXITCODE -ne 0) {
  Write-Host 'pip could not install yt-dlp. Check your internet connection and try again.' -ForegroundColor Red
  exit 1
}
$ytdlp = (& $python -m yt_dlp --version)
Write-Host "yt-dlp:  $ytdlp"

# 3. ffmpeg (needed to merge video+audio and to make MP3s)
if (Get-Command ffmpeg -ErrorAction SilentlyContinue) {
  Write-Host 'ffmpeg:  found'
} else {
  Write-Host 'ffmpeg:  NOT found. Install it with:  winget install Gyan.FFmpeg   (then restart Firefox)' -ForegroundColor Yellow
}

# 4. Copy the helper and write its launcher + Firefox host manifest
New-Item -ItemType Directory -Force -Path $Target | Out-Null
Copy-Item -Force (Join-Path $Source 'mp3ayri_helper.py'), (Join-Path $Source 'helper_*.py') $Target
$launcher = Join-Path $Target 'mp3ayri_helper.bat'
Set-Content -Path $launcher -Encoding ASCII -Value "@echo off`r`n`"$python`" -u `"%~dp0mp3ayri_helper.py`" %*`r`n"
$manifestPath = Join-Path $Target "$HostName.json"
$manifest = [ordered]@{
  name = $HostName
  description = 'MP3ayri Download Helper (yt-dlp)'
  path = $launcher
  type = 'stdio'
  allowed_extensions = @($ExtensionId)
}
# Write UTF-8 without BOM (Firefox expects plain JSON).
[System.IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json), (New-Object System.Text.UTF8Encoding $false))

# 5. Register with Firefox (current user only)
$key = "HKCU:\Software\Mozilla\NativeMessagingHosts\$HostName"
New-Item -Force -Path $key | Out-Null
Set-ItemProperty -Path $key -Name '(default)' -Value $manifestPath

Write-Host ''
Write-Host "Installed to $Target" -ForegroundColor Green
Write-Host 'Done. In Firefox open MP3ayri > Settings > Download helper and click Check.' -ForegroundColor Green
