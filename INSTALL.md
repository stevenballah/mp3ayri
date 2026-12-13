# Installing MP3ayri

MP3ayri has two parts:

| Part | What it does | Needed for |
| --- | --- | --- |
| **MP3ayri for Firefox** (the extension) | Finds video and audio on the page you're on, downloads files, converts to MP3 inside Firefox | Everything |
| **MP3ayri Download Helper** (optional, free) | A small app on your computer that uses [yt-dlp](https://github.com/yt-dlp/yt-dlp) to download from YouTube and 1,000+ streaming sites, and keeps yt-dlp updated automatically | Fast downloads from YouTube and similar sites |

You can install the extension alone. Add the Download Helper when you want fast downloads from streaming sites.

---

## Contents

1. [Requirements](#1-requirements)
2. [Install the Firefox extension](#2-install-the-firefox-extension)
3. [Install the Download Helper](#3-install-the-download-helper)
   - [Windows (recommended: setup .exe)](#windows-recommended-setup-exe)
   - [Windows (alternative: script installer)](#windows-alternative-script-installer)
   - [macOS and Linux](#macos-and-linux)
4. [Check that everything works](#4-check-that-everything-works)
5. [Using MP3ayri](#5-using-mp3ayri)
6. [Updates](#6-updates)
7. [Uninstalling](#7-uninstalling)
8. [Troubleshooting](#8-troubleshooting)
9. [Privacy and security](#9-privacy-and-security)
10. [FAQ](#10-faq)

---

## 1. Requirements

| | Minimum |
| --- | --- |
| Firefox | **128** or newer (desktop: Windows, macOS, Linux) |
| Download Helper on Windows | Windows 10 or 11, 64-bit. Nothing else: the setup brings yt-dlp and ffmpeg. |
| Download Helper on macOS / Linux | Python 3.9+ (macOS offers to install it). The setup brings yt-dlp and ffmpeg. |
| Disk space | Extension about 10 MB. Helper about 40 MB, plus about 200 MB if the setup has to download ffmpeg. |

---

## 2. Install the Firefox extension

### Option A: from Firefox Add-ons (once published)

1. Open the MP3ayri page on [addons.mozilla.org](https://addons.mozilla.org/) and click **Add to Firefox**.
2. Click **Add** in the confirmation.
3. Pin the icon: click the **puzzle piece** in the toolbar, click the gear next to **MP3ayri**, and choose **Pin to Toolbar**.

### Option B: from a GitHub release (signed `.xpi`)

1. Open the [Releases](https://github.com/stevenballah/mp3ayri/releases/latest) page and click `mp3ayri-<version>.xpi`.
2. Firefox asks whether to install it. Click **Continue to Installation**, then **Add**.
3. Pin the icon as described above.

### Option C: from source, for testing (temporary)

Use this if you cloned the repository or downloaded the source ZIP.

1. Install [Node.js](https://nodejs.org/) 20+ and run `npm install` in the project folder. This copies the FFmpeg engine into `vendor/`.
2. Open `about:debugging` in Firefox and click **This Firefox**.
3. Click **Load Temporary Add-on…** and choose `manifest.json` in the project folder.

> A temporary add-on is removed when Firefox closes. For permanent use, use Option A or B.

---

## 3. Install the Download Helper

The easiest way to start is from MP3ayri itself:

1. Open a YouTube video and click the MP3ayri icon.
2. On the video's card, click **Set up fast downloads**.
3. Firefox asks you to let MP3ayri **exchange messages with programs other than Firefox**. Click **Allow**. This is only used to talk to the helper.
4. MP3ayri opens **Settings → Download helper**. Follow the steps for your system below.

You can also go straight to the extension's **Settings → Download helper**, from the gear in the popup or `about:addons` → MP3ayri → **Preferences**.

### Windows (recommended: setup .exe)

1. In **Settings → Download helper**, click **Download setup (.exe)**.  
   Or download `MP3ayri-Helper-Setup.exe` from the [latest release](https://github.com/stevenballah/mp3ayri/releases/latest).
2. Click **Run setup**, or open `MP3ayri-Helper-Setup.exe` from your Downloads folder.
3. **If Windows SmartScreen appears** ("Windows protected your PC"), click **More info → Run anyway**. This happens because the setup is new and not yet code-signed, not because something is wrong with it.
4. A window shows the progress:

   ```
   MP3ayri Download Helper setup
   ========================================
   [1/4] Installing the helper
   [2/4] Downloading yt-dlp (verified with its SHA-256 checksum)
         yt-dlp 2026.12.06
   [3/4] Using ffmpeg found on this PC   (or: Downloading ffmpeg ... about 140 MB)
   [4/4] Registering with Firefox

   Done! MP3ayri can now download videos and MP3s quickly.
   ```

5. Press **Enter** to close the window. Go back to Firefox; the status updates by itself, or click **Check**.

**What the setup does:**

- Installs to `%LOCALAPPDATA%\MP3ayri\Helper`, for your Windows user only. No administrator rights are needed.
- Downloads the official standalone **yt-dlp.exe** from GitHub and refuses it unless its SHA-256 matches yt-dlp's published checksum.
- Uses your existing ffmpeg if one is on your PATH. Otherwise it downloads yt-dlp's recommended FFmpeg build, also checksum-verified.
- Registers the helper with Firefox (`HKEY_CURRENT_USER\Software\Mozilla\NativeMessagingHosts\mp3ayri_helper`). Only the MP3ayri extension is allowed to start it.
- Adds **MP3ayri Download Helper** to **Settings → Apps → Installed apps**, so you can uninstall it like any other app.
- Replaces the older script-based helper if you had it.

You can run the setup again at any time to repair or refresh the installation.

### Windows (alternative: script installer)

Use this if you can't run the `.exe`, or prefer plain scripts. Requires [Python 3](https://www.python.org/downloads/) with **Add python.exe to PATH** ticked.

1. In **Settings → Download helper**, click **or script installer (.zip)**.
2. In your Downloads folder, right-click `MP3ayri-helper.zip` → **Extract All…**
3. Open the extracted `MP3ayri-helper` folder and double-click **`install.cmd`**.
4. If it reports ffmpeg as missing, install it with `winget install Gyan.FFmpeg`, then restart Firefox.

> Run `install.cmd` from the **extracted** folder, not from inside the ZIP.

### macOS and Linux

1. In **Settings → Download helper**, click **Download setup**. `MP3ayri-Helper-Setup.sh` is saved to your Downloads folder.
2. Click **Copy command**.
3. Open Terminal (macOS: press **⌘ Space**, type **Terminal**, press **Return**), paste the command and press **Return**. It looks like this:

   ```sh
   sh ~/Downloads/MP3ayri-Helper-Setup.sh
   ```

4. Wait for **Done!**, then go back to MP3ayri. The status updates by itself.

You don't need Homebrew or an admin password. The setup:
- downloads the official standalone **yt-dlp** for your system and checks it against yt-dlp's published SHA-256 checksum;
- uses your existing **ffmpeg** if you have one (including Homebrew's). Otherwise it downloads one and checks its published checksum: on macOS the [Martin Riedl builds](https://ffmpeg.martin-riedl.de/) for Apple Silicon or Intel, on Linux [yt-dlp's FFmpeg builds](https://github.com/yt-dlp/FFmpeg-Builds);
- installs everything into `~/.local/share/mp3ayri/helper` and registers it with Firefox:
  - macOS: `~/Library/Application Support/Mozilla/NativeMessagingHosts/`
  - Linux: `~/.mozilla/native-messaging-hosts/`

The helper itself runs on **Python 3.9+**:
- **macOS:** if Python is missing, macOS offers to install the **Command Line Developer Tools**. Click **Install**, wait until it finishes, then run the command again.
- **Linux:** most systems already have it. Otherwise install it (`sudo apt install python3` or `sudo dnf install python3`).

Run the same command again at any time to repair or update the installation. Prefer separate files? Click **or installer files (.zip)**, extract it and run `sh ~/Downloads/MP3ayri-helper/install.sh`.

> **Firefox installed as a Snap or Flatpak (Linux):** sandboxed Firefox may not be able to start native helpers. If the status stays "Not installed", use Firefox from your distribution's package or from mozilla.org.

---

## 4. Check that everything works

1. Open MP3ayri → **Settings** → **Download helper** and click **Check**. You should see:

   ```
   Ready · helper 1.1.0 · yt-dlp 2026.12.06 · ffmpeg found · saves to C:\Users\you\Downloads
   ```

2. Open any YouTube video and click the MP3ayri icon. The video's card should show:
   - **Available: 2160p60 · 1440p60 · 1080p60 · 720p · …** (the qualities that video offers)
   - **Download Video** and **Download MP3** buttons

---

## 5. Using MP3ayri

### Websites with real media files

Most news, podcast, course and portfolio sites fall here. Cards offer:
- **Download Video / Download Audio**: the original file, in every quality the page offers.
- **Extract MP3**: converted inside Firefox at 320, 256, 192, 128 or 96 kbps.

### YouTube and other streaming sites (with the Download Helper)

1. Open the video and click the MP3ayri icon.
2. The card lists the **available qualities**.
3. **Download Video**: choose a quality. Each option shows its format, codec, frame rate, **HDR** if available, and estimated size, for example:

   ```
   ○ Best      4K60 · MP4 · VP9 · 60 fps · ≈ 1.2 GB      HDR
   ○ 4K60      MP4 · VP9 · 60 fps · ≈ 1.2 GB             HDR
   ○ 1440p60   MP4 · VP9 · 60 fps · ≈ 610 MB
   ● 1080p60   MP4 · H.264 · 60 fps · ≈ 229 MB
   ○ 720p      MP4 · H.264 · 30 fps · ≈ 112 MB
   ```

   Video and audio are saved together in one file:
   - MP4, preferring H.264 (plays everywhere) when the site offers that quality in H.264
   - otherwise VP9/AV1 inside MP4
   - MKV only if MP4 isn't possible
4. **Download MP3**: choose 320 / 256 / 192 / 128 / 96 kbps.
5. Follow progress in the **Downloads** tab, where you can cancel, retry, **open the file** or **show it in its folder**.

Files are saved to your **Downloads** folder, or `Downloads\MP3ayri` if you turn on *Save files into an "MP3ayri" subfolder* in Settings. File names look like `Video_Title_1080p.mp4` and `Video_Title_320kbps.mp3`.

### Without the Download Helper

Streaming sites can still be **recorded while the video plays** (**Or record it while it plays** on the card). This takes about half the video's length at 2× speed.

Protected (DRM) videos can't be saved with either method. That includes YouTube Movies, paid rentals and Netflix.

---

## 6. Updates

### yt-dlp updates itself

Sites, YouTube especially, change often, and yt-dlp releases fixes within days. The helper keeps yt-dlp current without any action from you:

| When | What happens |
| --- | --- |
| At most **once a day** | The helper checks for a new yt-dlp release in the background and installs it. Downloads wait a few seconds if an update is running. |
| A download **fails with a "site changed" error** (e.g. *Unable to extract*, *Sign in to confirm*, *HTTP Error 403*) | It updates yt-dlp to the latest **stable** release and retries. If that still fails, it switches to yt-dlp's **nightly** build, which usually gets fixes within hours, and retries again. |
| Whenever you like | **Settings → Download helper → Update yt-dlp now** |

The Settings page shows the last check time and whether the nightly channel is in use.

> No tool can promise downloads will *never* break. When a site makes a big change, there can be a short gap until yt-dlp publishes a fix. MP3ayri picks that fix up automatically as soon as it's available.

### The helper and the extension

- **Extension:** Firefox updates it automatically (Options A and B).
- **Helper:** when a new MP3ayri release includes a new helper, download and run the new `MP3ayri-Helper-Setup.exe`. It updates the existing installation in place.

---

## 7. Uninstalling

**The extension:** `about:addons` → MP3ayri → **⋯** → **Remove**.

**The Download Helper:**

| System | How |
| --- | --- |
| Windows (setup .exe) | **Settings → Apps → Installed apps → MP3ayri Download Helper → Uninstall**, or run `%LOCALAPPDATA%\MP3ayri\Helper\mp3ayri-helper.exe --uninstall` |
| Windows (script installer) | Double-click `uninstall.cmd` in the extracted `MP3ayri-helper` folder |
| macOS / Linux | `sh ~/.local/share/mp3ayri/helper/uninstall.sh` |

Uninstalling removes the helper folder and the Firefox registration. Files you downloaded stay where they are. On macOS and Linux this also removes the yt-dlp and ffmpeg the setup installed. The Windows script installer and older macOS/Linux setups installed yt-dlp with pip; remove it with `python -m pip uninstall yt-dlp` if you want.

---

## 8. Troubleshooting

| Problem | Fix |
| --- | --- |
| Status says **Not enabled yet** | Click **Check** and allow the permission Firefox asks for. |
| Status says **Not installed** after running the setup | Restart Firefox completely. If it persists, run the setup again. On Linux, see the Snap/Flatpak note in [macOS and Linux](#macos-and-linux). |
| SmartScreen blocks the setup | **More info → Run anyway**. Some antivirus tools flag new unsigned apps; allow `MP3ayri-Helper-Setup.exe` or use the script installer. |
| Setup says **Checksum mismatch** | The download was corrupted or altered. The setup refuses to install it. Check your connection or proxy and run the setup again. |
| Setup failed to download | The setup needs to reach `github.com`. Check your connection, VPN or proxy, then retry. |
| **ffmpeg NOT found** | Run the setup again (it downloads ffmpeg). Or install ffmpeg yourself (`winget install Gyan.FFmpeg`, `brew install ffmpeg`, `sudo apt install ffmpeg`) and restart Firefox. |
| A YouTube download fails | Wait a moment and retry: MP3ayri has already tried updating yt-dlp. You can also click **Update yt-dlp now**. Private, members-only, age-restricted and region-locked videos may not be downloadable. |
| "Sign in to confirm you're not a bot" | YouTube is rate-limiting your connection. Wait a while, avoid many downloads in a row, or try a different network. |
| No **Available** qualities on the card | The site may not be supported by yt-dlp; the card shows the reason. Use **Or record it while it plays**. |
| The card says the video is protected | It uses DRM. It can't be downloaded or recorded. |
| `install.ps1` shows garbled characters | You have an old copy of the script installer. Get a new one from Settings, or use the setup `.exe`. |

**Where things are (Windows, setup .exe):**
- Helper: `%LOCALAPPDATA%\MP3ayri\Helper\mp3ayri-helper.exe`
- yt-dlp: `%LOCALAPPDATA%\MP3ayri\Helper\yt-dlp.exe`
- ffmpeg, if the setup installed it: `%LOCALAPPDATA%\MP3ayri\Helper\ffmpeg\`
- Update log: `%LOCALAPPDATA%\MP3ayri\Helper\update-state.json`
- Firefox registration: `HKCU\Software\Mozilla\NativeMessagingHosts\mp3ayri_helper`

---

## 9. Privacy and security

- **No analytics, no tracking, no accounts.** MP3ayri does not send anything to its authors.
- **Your media stays on your computer.** MP3 conversion in the extension runs inside Firefox; the helper downloads straight to your Downloads folder.
- **The helper can only be started by the MP3ayri extension.** Firefox enforces this using the extension's ID.
- **It accepts only fixed, validated requests:** a page address, video or MP3, a quality and a bitrate. The extension cannot pass file paths or yt-dlp options, and the helper never runs shell commands from the browser.
- **It only writes to your Downloads folder**, and *Open file / Show in folder* only work for media files there.
- **Verified downloads:** the setup checks yt-dlp and ffmpeg against the SHA-256 checksums their projects publish.
- **Network use:** the helper contacts the site you download from, and GitHub to update yt-dlp (at most daily, or after a failure).

---

## 10. FAQ

**Is this legal?**  
Downloading is legal in many places for content you have the right to save, such as your own uploads, Creative Commons or public-domain videos, or content whose owner allows it. **YouTube's Terms of Service do not allow downloading** except through YouTube's own features, and other sites have their own terms. You are responsible for how you use MP3ayri. MP3ayri never bypasses DRM.

**Why does fast downloading need a separate app?**  
Firefox extensions can't run programs like yt-dlp, and YouTube does not offer its videos as plain files. The helper is the bridge. It's optional; without it you can still record streams while they play.

**Does the helper run all the time?**  
No. Firefox starts it only when MP3ayri needs it and closes it afterwards. It never starts with Windows.

**Which sites work?**  
Any page with real media files (extension only), plus every site [yt-dlp supports](https://github.com/yt-dlp/yt-dlp/blob/master/supportedsites.md) (with the helper).

**Why is the setup unsigned?**  
Code-signing certificates cost money. If MP3ayri is signed in a future release, SmartScreen will stop warning. You can always inspect the source in this repository and build the setup yourself (see [Building the Download Helper](https://github.com/stevenballah/mp3ayri#building-the-download-helper-mp3ayri-helper-setupexe) in the README).
