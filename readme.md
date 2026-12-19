# KodeKloud Downloader (Chrome extension)

Download any KodeKloud course you have access to: every lesson video as an MP4, English subtitles, article lessons as Markdown notes, and an offline index linking all of it. It runs on the current KodeKloud app (`app.kodekloud.com`) and uses your own signed-in session.

> **v1.0 is a rewrite.** The old version targeted KodeKloud's former Teachable site (jQuery, Manifest V2) and stopped working when KodeKloud moved platforms. This version is built with [WXT](https://wxt.dev), TypeScript, React and [Mediabunny](https://mediabunny.dev) on Manifest V3.

## What you get

For the lessons you select, in `Downloads/KodeKloud/<Course title>/` (only **Videos** is ticked by default; the popup remembers your choices):

| Output | File | Contents |
| --- | --- | --- |
| Videos | `NN - Module/NN - Lesson.mp4` | H.264 + AAC MP4 at the quality you pick (360p to 4K, default 1080p) |
| Subtitles | `NN - Module/NN - Lesson.en.vtt` | English captions, next to each video (VLC, IINA, mpv pick them up) |
| Article lessons | `NN - Module/NN - Lesson.md` | Each article lesson as a Markdown note with front matter |
| Course index | `index.html` | Offline page listing every lesson, with **Play** links to the saved files |
| More formats | `outline.md`, `video-links.txt`, `course.json` | Markdown outline, Vimeo URLs, machine-readable dump |

Labs are listed in the index but can't be downloaded, because they are interactive environments. Lessons your plan doesn't include are skipped and reported at the end.

## Requirements

- Chrome, Edge, Brave or another Chromium browser, version 116 or newer
- A KodeKloud account with access to the course (free courses work on a free account)
- Disk space: roughly 700 MB per hour of video at 1080p (KodeKloud lessons are mostly slides)

## Install

The extension isn't on the Chrome Web Store, so you load it yourself. No build tools needed:

1. Download `kodekloud-downloader-<version>-chrome.zip` from the [latest release](https://github.com/erfansahaf/kodekloud-downloader/releases/latest) and unzip it.
2. Open `chrome://extensions`, then turn on **Developer mode** (top right).
3. Click **Load unpacked** and select the unzipped folder (the one that contains `manifest.json`).
4. Pin **KodeKloud Downloader** from the extensions menu.

Keep the folder where it is: Chrome loads the extension from it. To update, download the new release, replace the folder's contents, and click the reload icon on the extension's card.

### Or build it from source

```sh
bun install      # or npm install
bun run build    # outputs dist/chrome
```

Then load **`dist/chrome`** as above (not the repo folder itself, which gives "Manifest file is missing"). After pulling changes, run `bun run build` again and reload the extension.

## Use

1. Sign in at [app.kodekloud.com](https://app.kodekloud.com) and open a course, for example `app.kodekloud.com/learn/course/<course>/overview`. Any page of the course works, including a lesson.
2. Click the extension icon. The course loads with every lesson selected. Expand a module to pick individual lessons.
3. Choose what to save and the video quality, then click **Export**.
4. Keep the KodeKloud tab open until the export finishes. You can close the popup; reopen it to see progress, **Pause**/**Resume**, or cancel.

Videos download one at a time, so a long course takes a while.

- **Pause** takes effect right away, even mid-video, and lasts as long as the browser stays open; closing the browser cancels the export.
- Vimeo's download links expire about an hour after they're issued. When that happens (after a long pause, or on a slow connection) the extension gets fresh links and continues where it stopped.
- Exporting the same course again **replaces** files with the same names instead of creating "(1)" copies.
- Lessons that can't be saved (not in your plan, no video, a network failure) are skipped and listed at the end; the rest of the export carries on.

## How it works

1. **Course and lessons.** The KodeKloud app keeps your session in the page and calls `lms-api.kodekloud.com/api/v1` with a short-lived token. The extension runs those same requests inside your KodeKloud tab (`chrome.scripting`, main world) through the app's own auth helper. The app refreshes the token, and the token never leaves the page.
2. **Videos.** Lessons are Vimeo videos whose player only loads for KodeKloud's site. A `declarativeNetRequest` session rule gives the extension's own requests to `player.vimeo.com` the Referer a KodeKloud page sends. It is limited to requests from this extension outside any tab, so it never touches web pages. The player page links to a DASH playlist with separate video and audio streams (there are no ready-made MP4 files).
3. **Assembling.** An offscreen document downloads the chosen video stream and the AAC audio into the extension's private file system (OPFS, so large files don't sit in memory). It then combines them into one MP4 with Mediabunny, copying the encoded packets without re-encoding. `chrome.downloads` saves the result, and the temp files are deleted.

Permissions:

| Permission | Why |
| --- | --- |
| `app.kodekloud.com` + `scripting` | Run the API requests inside your signed-in tab |
| `activeTab` | Read the current tab's address when you click the icon (to offer opening a kodekloud.com course in the app) |
| `player.vimeo.com` + `declarativeNetRequestWithHostAccess` | Read each lesson's Vimeo player page with KodeKloud's Referer |
| `offscreen` | Download segments and build MP4 files (service workers can't) |
| `downloads` | Save files |
| `storage` | Progress and your chosen options |

If KodeKloud or Vimeo changes things, look in `lib/page-bridge.ts` and `lib/kodekloud-api.ts` (KodeKloud) or `lib/vimeo.ts` (Vimeo).

## Development

```sh
bun run dev        # opens a browser with the extension loaded and hot reload
bun run build      # production build in dist/chrome
bun run zip        # build the release .zip in dist/
bun run test       # unit tests (Vitest)
bun run typecheck
```

**Publishing a release:** bump `version` in `package.json`, commit, then push a matching tag:

```sh
git tag v1.0.1 && git push origin v1.0.1
```

The [Release workflow](.github/workflows/release.yml) typechecks, tests, builds the zip and publishes it as a GitHub release.

Project layout:

```
entrypoints/
  background.ts        service worker: messages, export jobs
  popup/               React popup (course picker, options, progress)
  offscreen/           segment downloads, OPFS temp files, MP4 muxing, blob URLs
lib/
  page-bridge.ts       function injected into the KodeKloud tab to call the API
  kodekloud-api.ts     typed API calls + error mapping
  job.ts               export job: lessons → articles → videos → index files
  video-download.ts    per-lesson video: player config, playlist, offscreen task, save
  vimeo.ts             player config parsing, stream selection, segment URLs, captions
  remux.ts             video + audio fMP4 → one MP4 (Mediabunny, no re-encode)
  referer-rule.ts      the declarativeNetRequest session rule
  pause-gate.ts        pause/resume checkpoint used by the job and video tasks
  exporters.ts         HTML / Markdown / TXT / JSON / article builders
  course.ts            ordering, numbering, file paths
  filenames.ts         safe file names, durations
assets/icon.svg        extension icon; every PNG size is generated from it at build time
.github/workflows/     release.yml: builds and publishes the zip when a version tag is pushed
tests/                 Vitest unit tests (+ small fMP4 fixtures)
```

## Disclaimer

For personal, offline use of courses you have legitimate access to. Don't redistribute downloaded content. Respect KodeKloud's terms of service. Use at your own risk.
