# MP3ayri

**Your media. Your format. Your choice.**

MP3ayri is a Firefox extension that finds the video and audio files a web page makes accessible. You can download them in their original quality, or extract the audio to MP3 (320, 256, 192, 128 or 96 kbps). For **streamed video** (YouTube and 1,000+ other sites), it hands the page to the optional **MP3ayri Download Helper**, which uses [yt-dlp](https://github.com/yt-dlp/yt-dlp) to download the video and audio (or an MP3) at full speed. Without the helper, it can **record the stream while it plays**. Everything is processed locally in your browser with FFmpeg compiled to WebAssembly. Media is never uploaded anywhere.

**→ Installation guide for users: [INSTALL.md](INSTALL.md)**

| Detected media | Extract MP3 | Choose quality | Streaming site + helper | Downloads |
| --- | --- | --- | --- | --- |
| ![](docs/screenshots/01-detected.png) | ![](docs/screenshots/02-extract-mp3.png) | ![](docs/screenshots/03-video-quality.png) | ![](docs/screenshots/08-helper-qualities.png) | ![](docs/screenshots/04-downloads.png) |

## Install for testing (temporary add-on)

1. Run `npm install` in this folder. This copies the FFmpeg core into `vendor/ffmpeg/`. The folder already contains it if you received a prepared copy.
2. Open Firefox (version 128 or newer) and go to `about:debugging`.
3. Select **This Firefox**, then **Load Temporary Add-on…**
4. Choose `manifest.json` in this folder.
5. Open a page that contains video or audio, then click the MP3ayri toolbar icon. New add-ons start in the Extensions (puzzle-piece) menu; pin MP3ayri to the toolbar from there.

A packaged build is produced at `dist/mp3ayri-<version>.zip` (for example `dist/mp3ayri-1.0.1.zip`) by `npm run package`. In `about:debugging` you can also load that ZIP.

### Try it on the bundled test pages

```sh
npm run test:media   # generates the synthetic test media (needs ffmpeg on PATH)
npm run serve        # http://localhost:8765/
```

## Using MP3ayri

1. Open a page and click the toolbar icon. MP3ayri scans the active tab straight away.
2. Every accessible media file appears as a card showing title, thumbnail, resolution, format, duration and size.
3. **Download Video** / **Download Audio** lists only the qualities the page really exposes. A single file is offered as "Original". Several `<source>` variants are offered individually.
4. **Extract MP3** lets you pick 320 / 256 / 192 / 128 / 96 kbps. The first time, Firefox asks you to allow MP3ayri to read files from that site. The file is fetched, converted locally and saved as `Title_320kbps.mp3`.
5. **Downloads** shows real progress, speed, pause/resume, cancel, retry, open file and show in folder.
6. **Settings** (also available as a full page in Add-ons Manager → MP3ayri → Preferences) stores everything in `browser.storage.local`.

### Streamed video (YouTube and similar): fast download with the Download Helper

Sites like YouTube have no single video file on the page. MP3ayri shows them as **Streamed** cards.

**Setup:** [INSTALL.md](INSTALL.md) has step-by-step instructions.
- **Windows:** one click on **Download setup (.exe)** in Settings → *Download helper*, then **Run setup**. No Python needed.
- **macOS/Linux:** **Download setup**, then paste one command into Terminal. It brings yt-dlp and ffmpeg (checksum-verified). No Homebrew needed.

**Using it:** with the helper installed, a streamed card shows:
- the **available qualities** read from the site, for example `Available: 4K60 · 1440p60 · 1080p60 · 720p`
- **Download Video**: the picker lists each quality with container, codec, frame rate, HDR and estimated total size (video + audio). The download is the best stream up to that height, preferring H.264 + AAC in MP4, merged without re-encoding.
- **Download MP3**: 320, 256, 192, 128 or 96 kbps.

Progress, cancel, retry, *Open file* and *Show in folder* are in Downloads.

**yt-dlp updates itself** (`helper/helper_updater.py`):
- It checks in the background at most once every 24 hours.
- When a download fails with a "site changed" error (unable to extract, bot check, HTTP 403, and similar), it updates to the latest stable release and retries. If that fails too, it switches to the nightly channel and retries again.
- Settings has **Update yt-dlp now** and shows the last check.
- The standalone `yt-dlp.exe` installed by the setup updates with `-U` / `--update-to nightly`. Script installs update through pip.

**How it is kept safe:**
- Firefox only lets the MP3ayri extension (by its ID) start the helper.
- The extension sends only `{page URL, video/MP3, height, bitrate, subfolder yes/no}`. It never sends file paths or yt-dlp options, and URLs follow `--`.
- The helper writes only into your Downloads folder, and *Open/Show* only work on media files there.
- The setup downloads yt-dlp and ffmpeg from their official GitHub releases and **verifies their SHA-256** against the published checksum files.
- The add-on package contains no helper code. The script installer is stored as data (`assets/helper-bundle.json`), and the `.exe` is downloaded from your GitHub release.

### Fallback: record while it plays

Without the helper, or for live streams and sites yt-dlp doesn't support, the card's **Or record it while it plays** link offers **Record Video** and **Record MP3**. These capture what the site's player feeds the browser through **MediaSource**:

1. Choose Record Video or Record MP3 (pick a bitrate). The first time on a site, Firefox asks you to allow MP3ayri on that site.
2. The page reloads, so the recorder sees the player from its very first chunk. The video then plays from the start, muted, at the speed set in Settings (2× by default; 1× and 4× are available). A small "MP3ayri · Recording …%" pill with **Cancel** appears on the page, and progress is also shown in Downloads.
3. MP3ayri keeps a copy of exactly what the player appends, together with the time range each chunk covers. When playback ends:
   - it picks the main video by duration, skipping pre-roll ads that play on their own MediaSource;
   - it puts chunks back in time order and drops duplicates (players append out of order after seeks);
   - it handles quality switches, and merges a stream the player rebuilt after an error.
4. **Record Video** joins audio and video **without re-encoding** (`-c copy`), usually into WebM (VP9/AV1 + Opus) or MP4 (H.264 + AAC). **Record MP3** encodes the audio at your bitrate. The file is saved through Firefox's downloads, and the recorder scripts are removed.

You get the quality the player is streaming, so choose it in the site's player first. Keep the tab open and don't skip around while it records. If less than 97% of the stream was captured, the download card says so.

**DRM-protected (EME) media is always refused.** That includes YouTube Movies, paid rentals and Netflix: the scanner checks `video.mediaKeys`, and the recorder checks init segments for protection boxes. HLS played natively from an `.m3u8` URL and broken links (404/403) are listed as not downloadable, with the reason.

> **Your responsibility:** YouTube's Terms of Service do not allow downloading except through YouTube's own features, and other sites have similar terms. Only record content you have the right to save. Google bans YouTube downloaders from the Chrome Web Store; check Mozilla's current add-on policies before you submit this feature to addons.mozilla.org.

## What it detects

| Source | How |
| --- | --- |
| `<video>` / `<audio>` | `src`, `currentSrc`, every `<source>` child (`type`, `size`/`res`/`label` quality hints), duration, dimensions, poster, playing state, EME status, player errors. Open shadow roots are included. |
| Resources the page already loaded | Resource Timing API (no extra requests) |
| Direct links | `<a href="….mp4">` and the other media extensions |
| Open Graph | `og:video`, `og:audio` that point at media files |
| MediaSource players | `<video>`/`<audio>` whose source is a MediaSource `blob:` (YouTube and other adaptive players). Offered for recording. Duplicate hidden players (previews, miniplayers) are merged. |
| Media added later | `MutationObserver` (new elements, `src` changes) plus `loadedmetadata`, `loadeddata`, `durationchange`, `canplay` and `play` events. While the popup is open, new media appears without a rescan. |
| Frames | Every frame Firefox allows the extension to access; others are skipped gracefully |

Duplicates are merged by a stable ID derived from the media URLs. Sizes come from a `HEAD` request made with the page's own origin, where the server permits it. Segment requests a player makes with `fetch`/XHR are not listed as separate files. Page titles are cleaned for filenames: "(3) My Video - YouTube" becomes "My Video".

## Architecture

```
manifest.json            Firefox MV3 manifest (event page, ES modules)
background/
  background.js          entry: top-level listeners (messages, downloads, notifications)
  message-handler.js     sender checks + payload validation + routing
  download-manager.js    history, direct downloads, MP3 jobs, Firefox download events
  recorder.js            stream recording sessions: site scripts, reload, capture, finalize
  notifications.js       optional notifications (each category can be disabled)
  keepalive.js           keeps the event page alive only while a conversion runs
  helper.js              Download Helper bridge (native messaging -> yt-dlp)
helper/                  Download Helper (Python; built into MP3ayri-Helper-Setup.exe)
  mp3ayri_helper.py      native-messaging host + entry point (install / uninstall / update)
  helper_formats.py      yt-dlp formats -> quality menu (height, fps, codec, HDR, size)
  helper_updater.py      yt-dlp self-update (daily + repair-on-failure, stable -> nightly)
  helper_setup.py        Windows installer: verified yt-dlp/ffmpeg download, registry, Apps entry
  install.* / uninstall.*  script installers (macOS/Linux, Windows fallback)
content/                 classic scripts injected on demand via scripting.executeScript
  media-scanner.js       detection engine
  observer.js            MutationObserver + media events, debounced, pushes updates
  detector.js            entry point called by the popup
  mse-hook.js            page-world hook (MediaSource/SourceBuffer), registered only while recording
  mse-relay.js           isolated relay: forwards chunks, drives playback, on-page progress pill
audio/
  conversion-worker.js   module Worker running the FFmpeg WebAssembly core (WORKERFS input)
  ffmpeg-engine.js       lazy loading, queue, cancel (terminate), idle shutdown
  audio-converter.js     fetch with progress -> FFmpeg -> MP3 frame verification
  stream-muxer.js        recorded-stream planning: pick stream, order/dedupe, pieces, FFmpeg job
popup/                   popup UI (components/: header, media-card, quality-selector,
                         download-card, settings-form, icons, dom)
options/                 full-page settings + shared design tokens
utils/                   filename, format, media-types, validation, storage, messaging, errors
vendor/ffmpeg/           @ffmpeg/core 0.12.10 (single-thread, includes libmp3lame)
tests/                   unit tests, E2E tests, test server, test pages, media generator
```

### MP3 conversion pipeline

1. The popup requests host permission for the media's origin, inside the click handler as Firefox requires.
2. The background fetches the file with real byte progress. Size limits apply (Settings → Audio, default 512 MB).
3. The FFmpeg core is loaded only now, in a Worker. The source Blob is mounted read-only with WORKERFS, so it is not copied into WebAssembly memory.
4. `ffprobe` checks that an audio stream exists. Files without one get a clear "no audio track" error.
5. FFmpeg runs `-map 0:a:0 -vn -c:a libmp3lame -b:a <bitrate>k -ar <rate> -ac <channels> -id3v2_version 3 -write_xing 1`. The selected bitrate is the `-b:a` argument, and the exact arguments are stored with each job.
6. The output is checked by walking its MPEG Layer III frames. The measured bitrate must equal the one you selected.
7. The MP3 is handed to `browser.downloads.download()` through an object URL, which is revoked when the download finishes.

Cancelling terminates the worker, which frees its memory, and the next job starts a fresh engine. Progress comes from FFmpeg's own progress callback.

## Permissions

| Permission | Why |
| --- | --- |
| `activeTab` | Read the current tab only when you click the toolbar icon. No access to other tabs or browsing. |
| `scripting` | Inject the detector into that tab on demand. While a stream recording runs, it also registers the recorder scripts for that one site (removed afterwards). |
| `downloads`, `downloads.open` | Save files through Firefox's download manager; open/show finished files |
| `storage` | Settings and download history |
| `notifications` | Optional notifications (can be turned off) |
| `nativeMessaging` (optional) | Requested only when you set up the Download Helper. It lets the extension talk to the helper program, and nothing else. |
| `optional_host_permissions` (http/https) | **Requested per site, only when needed.** For MP3 extraction, reading a file's bytes needs access to the site that serves it, which is often a CDN. For stream recording, MP3ayri needs access to the page's own site so its recorder is in place before the player starts. Firefox shows its own prompt, and MP3ayri asks only for that one origin (for example `https://www.youtube.com/*`). |

Plain downloads need no host permission, because Firefox's download manager fetches the file itself.

## Firefox-specific decisions

- **MV3 event page, not a service worker.** Firefox MV3 uses `background.scripts` (with `"type": "module"`). Event pages can create Workers, which FFmpeg needs.
- **Keep-alive only during conversion.** Firefox suspends idle event pages after about 30 s. While a conversion is running, `keepalive.js` calls `runtime.getPlatformInfo()` every 20 s, because extension API calls reset Firefox's idle timer. It stops as soon as no job is active.
- **CSP** `script-src 'self' 'wasm-unsafe-eval'`. This is required to compile WebAssembly in extension pages and workers. No remote code is loaded, and the FFmpeg core ships inside the package.
- **Content scripts are classic scripts**, because Firefox cannot inject ES-module content scripts. They share one namespace and are idempotent, so re-injecting them on every popup open is safe.
- **Stream recorder.** It uses `scripting.registerContentScripts` with `world: "MAIN"` and `runAt: "document_start"` (Firefox 128+) for the one approved site, plus an isolated relay script. They are registered with `persistAcrossSessions: false` and removed when the recording ends. Chunks cross from the page to the extension as **Blobs**, because Firefox's Xray security boundary makes raw ArrayBuffers from page scripts unreadable to content scripts.
- **Paused downloads**: Firefox reports a paused download as `state: "interrupted"` with `paused: true`. MP3ayri treats that as paused, not failed.
- `downloads.open()` must run directly inside a user click in Firefox. The popup calls it from the click handler.
- `browser_specific_settings.gecko.data_collection_permissions` is set to `["none"]` (required for new AMO submissions). Minimum Firefox is 128 (ESR).
- No Chrome-only APIs (`chrome.offscreen`, `declarativeNetRequest`, etc.) are used.

## Privacy

No analytics, no tracking and no remote servers. Media is processed locally and never uploaded. MP3ayri reads a page only when you open the popup on it. Settings and history stay in your Firefox profile. Page-provided text is always rendered with `textContent`; nothing from a page is inserted as HTML. Filenames are sanitised against path traversal, reserved names, control and bidi characters.

## Testing

```sh
npm test               # unit tests (Node test runner)
npm run test:e2e       # end-to-end in the installed Firefox (puppeteer-core over WebDriver BiDi)
MP3AYRI_HELPER_PYTHON=/path/to/python-with-yt-dlp npm run test:helper   # helper unit + protocol tests
MP3AYRI_HELPER_CMD=dist/MP3ayri-Helper-Setup.exe ...  npm run test:helper  # the same tests against the built .exe
npm run test:screenshots
npx web-ext lint --source-dir . --ignore-files "node_modules/**" "tests/**" "docs/**" "scripts/**" "dist/**" "helper/**" package.json package-lock.json README.md
```

The E2E tests use the system Firefox (set `FIREFOX_PATH` if it isn't found) and the system `ffmpeg`/`ffprobe` to verify outputs. No geckodriver is needed.

- **`tests/e2e/run-e2e.mjs`** (47 checks) loads a test copy of the extension. That copy pre-grants host access, because automation cannot click toolbar buttons or approve prompts. A small test-only hook opens extension pages. The suite covers:
  - detection on all 14 test pages: single, multiple and duplicate media, WebM, MP3 link, `<audio>`, dynamically injected video and audio, no media, unsupported formats, invalid URLs, quality variants
  - genuine Rescan
  - real downloads, compared byte-for-byte with the source (SHA-256)
  - quality selection
  - live progress, pause, resume and cancel on a throttled 40 MB download
  - retry after a server failure
  - large-file confirmation
  - 403, 404 and HTML-instead-of-media errors
  - MP4→MP3 at all five bitrates (ffprobe confirms an exact 320, 256, 192, 128 or 96 kbps, the duration and the ID3 title, and ffmpeg decodes each file without errors)
  - conversion from MOV, M4A, WAV, AAC, FLAC, OGG, MP3, WebM, MP4 and 8 kHz mono WAV
  - cross-origin media
  - conversion progress and cancellation
  - no-audio-track, corrupt-file, unsupported-format and file-too-large errors
  - settings persistence across sessions and the options page
  - notifications
  - clearing history
  - **streamed video (MediaSource)**, using a local DASH player (VP9/Opus WebM and H.264/AAC MP4, two qualities) that plays a pre-roll ad on its own MediaSource, switches quality mid-stream and appends segments out of order:
    - one recordable card with a clean title
    - Record MP3 (128 kbps, 20 s, 99.9% coverage, joined from 2 pieces)
    - Record Video into WebM (VP9 + Opus, stream copy) and into MP4 (H.264 + AAC)
    - cancelling a recording from Downloads (recorder removed, player restored)
    - a DRM (Clear Key EME) player refused
- **`tests/e2e/toolbar-activetab.mjs`** uses the **unmodified production manifest**. It clicks the real toolbar button, checks that the activeTab grant lets the popup find the media (toolbar badge), downloads a video without any host permission, triggers Extract MP3, approves Firefox's real permission prompt, and verifies the saved MP3. It also checks that only the single media origin was granted. It then records a streamed video on a second site through the real permission prompt (MP3, 192 kbps, 20.02 s) and confirms the recorder scripts are removed and access is limited to the sites you approved.

The test media is synthesised by `npm run test:media` (ffmpeg test patterns and tones), so there are no licensing concerns.

- **`tests/helper/test_helper_units.py`** (14 checks, no network):
  - the quality menu mirrors the real format selection (fps first, then H.264 > VP9 > AV1, audio size added, HDR flagged, size from bitrate when missing)
  - the updater (`-U`, `--update-to nightly`, pip `--pre`, the 24-hour schedule, repair only on site-change errors with a cooldown)
  - checksum lookup, and rejection of a tampered download
  - ffmpeg extraction
  - an offline install that writes a correct Firefox manifest
  - started-by-Firefox vs double-click dispatch
- **`tests/helper/helper-protocol.test.mjs`** (9 checks), run against the script and against the built `.exe`. With `MP3AYRI_TEST_BUNDLED=1` it uses an installed helper's own `yt-dlp.exe` and also checks a live self-update. Covered:
  - `hello`; `info` with the real qualities of a DASH stream
  - a 360p H.264 + AAC MP4 download, and MP3s at 320 and 128 kbps
  - cancel, with partial files removed; 404 reporting
  - rejection of option injection, bad bitrates/qualities, path-traversal job IDs, `file:` URLs, opening files outside Downloads, and unknown commands
- **Download Helper setup, run for real** into a scratch folder: it downloaded `yt-dlp.exe`, verified its SHA-256, detected ffmpeg, and wrote the manifest. Registration was skipped with `--no-register`.
- **Firefox → installed helper → yt-dlp** (E2E, when a helper is installed): the card shows `720p · 360p`, the picker shows Best/720p/360p, a 360p H.264 + AAC MP4 is downloaded, and so is an MP3 at 192 kbps. The *Download setup (.exe)* button fetches the release asset byte-for-byte.

**YouTube itself:** on the real site, using the production build with a real toolbar click, these steps were confirmed:
- detection: one card, with the title cleaned of " - YouTube"
- the site permission prompt
- the page reload
- the recorder capturing playback at 2× and 4×

A full YouTube recording could **not** be completed in this automated environment. YouTube stops a headless, signed-out automated browser after about 60 s of playback ("Something went wrong. Refresh or try again later."), and it does this with MP3ayri disabled too. Test YouTube in your own Firefox.

**Not covered by automated tests:**
- real third-party websites
- private windows
- the popup closing while a permission prompt is open (the background handles this by waiting for `permissions.onAdded`)
- `downloads.open`/`show` (they require a real click in the popup)
- the "Ask where to save" dialog
- very large files near the memory limit

## Building the Download Helper (`MP3ayri-Helper-Setup.exe`)

On Windows, with a **stable** Python 3.12 or 3.13 (not a beta):

```sh
python -m pip install pyinstaller pillow
npm run build:helper          # -> dist/MP3ayri-Helper-Setup.exe (≈ 16 MB)
```

Set `MP3AYRI_BUILD_PYTHON` to choose a specific Python. The `.exe` contains only the helper. yt-dlp and ffmpeg are downloaded and verified by the setup on the user's PC, so you never redistribute them.

**Publishing a release** (the extension downloads the setup from here):

1. Set `homepage_url` in `manifest.json` to your GitHub repository, currently `https://github.com/stevenballah/mp3ayri`. The *Download setup (.exe)* button uses `<homepage_url>/releases/latest/download/MP3ayri-Helper-Setup.exe`.
2. Run `npm run package` and `npm run build:helper`.
3. Create a GitHub Release and attach `MP3ayri-Helper-Setup.exe`, plus your signed `mp3ayri-<version>.xpi` if you self-distribute.
4. Optional but recommended: code-sign the `.exe` (for example with Azure Trusted Signing) so Windows SmartScreen does not warn users.

## Packaging and submitting to addons.mozilla.org

1. `npm install && npm run package` creates `dist/mp3ayri-<version>.zip` (for example `dist/mp3ayri-1.0.1.zip`). It contains only runtime files, with forward-slash paths and no tests or node_modules.
2. Run `web-ext lint` (see above). The current result is 0 errors, 0 warnings, 0 notices.
3. Sign in at <https://addons.mozilla.org/developers/>, choose **Submit a New Add-on**, and upload the ZIP. Choose "On this site" for public listing, or "On your own" for a self-distributed signed XPI.
4. **Source code:** `vendor/ffmpeg/ffmpeg-core.js` and `.wasm` are unmodified files from the npm package `@ffmpeg/core@0.12.10`. Tell reviewers this, link <https://github.com/ffmpegwasm/ffmpeg.wasm>, and upload this repository as the source package. Reproduce with `npm ci && npm run package`.
5. **Data collection:** none. **License:** GPL-3.0-or-later (see `LICENSE`), which is compatible with the bundled GPL-2.0-or-later FFmpeg core.
6. Before publishing, replace the placeholder `homepage_url` and, if you want, the add-on ID `mp3ayri@mp3ayri.app` in `manifest.json` with your own. The ID cannot change after the first AMO upload.

## Limitations

- Direct files download immediately. Streamed (MediaSource) video can only be **recorded while it plays**: a 10-minute video takes about 5 minutes at 2×. DRM-protected media cannot be saved at all, by design.
- Stream recording depends on the site's player. If the player pauses for a long time, shows an error or skips ahead, the recording stops after 90 s without progress, or is saved with a coverage warning. Some sites (YouTube included) may limit playback speed or block unusual playback; use 1× or 2× if 4× stalls.
- MP3 conversion and stream recording run in browser memory. The default limit is 512 MB (configurable from 128 MB to 1 GB), which covers roughly 30–60 minutes of 1080p streamed video. Larger jobs are refused with an explanation instead of freezing the browser.
- Some sites block hot-linking (HTTP 403) or require cookies that a separate request does not carry. MP3ayri reports the server's answer.
- Quality options are exactly the variants the page exposes. MP3ayri never invents resolutions, and a higher MP3 bitrate cannot restore quality the source never had.

## License

MP3ayri is free software, licensed under the GNU General Public License v3.0 or later. See [LICENSE](LICENSE). The bundled FFmpeg core (`@ffmpeg/core`) is licensed under GPL-2.0-or-later.
