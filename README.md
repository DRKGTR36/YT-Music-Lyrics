# YTM Dual Column Lyrics

YouTube Music shows you a lyrics tab. Half the time it is static text that never moves, and the rest of the time it is missing entirely.

This extension fixes that. It pulls synced lyrics from [LRCLIB](https://lrclib.net), lines them up with the audio, and puts the one you are singing along with right in the middle of the panel where your eyes already are. For music videos it also throws a clean fullscreen subtitle overlay on top.

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Latest release](https://img.shields.io/github/v/release/DRKGTR36/YT-Music-Lyrics?label=download)](https://github.com/DRKGTR36/YT-Music-Lyrics/releases/latest)

## What you get

- **Synced lyrics that actually follow the song.** Seven lines, the current one in the middle, everything dimming in and out around it. Click any line to jump the song there.
- **The active line lands exactly in the middle.** Not "close enough" - it sits on the eye level, and it stays there from a narrow window up to a wide desktop.
- **Nothing gets cut off.** The text sizes itself to the width of the column, so a long French verse wraps instead of running off the edge.
- **A column of its own.** Lyrics in the middle, artist/album/source above, sync controls below. Nothing moves when the lyrics scroll.
- **Info on tap.** Drag the little grip at the top (or scroll on it) and the artist, album and source slide down. Push it back up and they disappear.
- **Timing that you control.** `-0.5s` and `+0.5s` nudge the lyrics per track, and the setting sticks for that song.
- **Instrumental breaks marked.** Long gaps in the lyrics get a note instead of a frozen line.
- **Duets that read properly.** When the singing changes hands, the lines shift left and right so you can tell the two voices apart.
- **Fullscreen subtitles.** Just two lines: the one before, dimmed, and the current one, bright. Toggle it with the `Lirik: ON/OFF` pill.
- **The player bar gets out of the way** in fullscreen and comes back when you hover near the bottom.
- **A proper answer when there are no lyrics.** Instead of an empty panel or a line stuck forever, you get "Lirik tidak tersedia untuk lagu ini." - in the tab and in fullscreen.

## Install it

### Chrome, Edge, Brave, Opera

1. Download the `.zip` from the [latest release](https://github.com/DRKGTR36/YT-Music-Lyrics/releases/latest).
2. Unzip it somewhere you will keep it.
3. Open `chrome://extensions`.
4. Turn on **Developer mode** (top right).
5. **Load unpacked**, pick the folder you unzipped.
6. Go to <https://music.youtube.com> and play something.

The zip holds `manifest.json`, `background.js`, `content.js` and `styles.css`. Nothing else is needed at runtime.

### Firefox

Firefox runs Manifest V3 without service workers, so it needs the background script declared the Firefox way. The manifest already does both, so the same folder works.

1. Download the `.zip` from the [latest release](https://github.com/DRKGTR36/YT-Music-Lyrics/releases/latest).
2. Unzip it.
3. Open `about:debugging#/runtime/this-firefox`.
4. **Load Temporary Add-on** and pick `manifest.json` in the folder you unzipped.
5. Go to <https://music.youtube.com> and play something.

> The temporary add-on goes away when Firefox closes. For a permanent install you need a signed `.xpi` - that is a Mozilla requirement, not a limitation of this extension. Build the `.xpi` by zipping the same four files and signing it through [addons.mozilla.org](https://addons.mozilla.org).

### Chrome Web Store

Not up yet. The release zip works right now if you do not want to wait.

## How to use it

| What you want | How |
| --- | --- |
| Bring up the lyrics | Open the **Lyrics** tab, or let the extension pick it for you |
| See artist, album, source | Drag the grip at the top of the lyrics down, or scroll down on it. Push it up to hide it again |
| Jump to a line | Click it |
| Fix the timing | `-0.5s` / `+0.5s` below the lyrics. Click the number to reset |
| Toggle fullscreen lyrics | The `Lirik: ON/OFF` pill in the corner |
| Browse on your own | Scroll the lyrics. Auto-follow pauses for four seconds so you can read ahead |

## Working on it

Plain JavaScript. No build step, no dependencies, no framework.

```text
YT-Music-Lyrics/
├── manifest.json         # Works in Chrome and Firefox
├── background.js         # Background worker: asks LRCLIB for lyrics
├── content.js            # The extension: parsing, syncing, panel, fullscreen
├── styles.css            # Panel, overlay, transitions
└── tests/
    ├── layout-check.js   # Checks the panel renders the way it should
    └── firefox-check.js  # Installs into Firefox and checks it works
```

Load the folder unpacked and hit reload in `chrome://extensions` after every change.

### Checks

```bash
node --check content.js
node --check background.js
node --check tests/layout-check.js
node --check tests/firefox-check.js
node -e "JSON.parse(require('fs').readFileSync('manifest.json','utf8'))"
node tests/layout-check.js
node tests/firefox-check.js
```

`tests/layout-check.js` spins up a headless Chrome, loads the actual extension code into a fake YouTube Music page, and checks that no lyric line gets clipped and that the highlighted line sits dead centre.

`tests/firefox-check.js` does the same in Firefox, over the WebDriver BiDi protocol. It installs the extension the way Firefox wants it and opens YouTube Music for real.

Both need a browser installed. They print `SKIP` and pass when they cannot find one, so a machine without Firefox does not break the build. Set `CHROME_PATH` or `FIREFOX_PATH` if the browser lives somewhere unusual.

Everything the tests write goes into a temporary folder that is deleted with the session. Nothing ends up in the repository.

CI runs the same checks on every pull request, in Chrome and in Firefox.

### Releases

Push a tag and the release workflow builds the zip and publishes it:

```bash
git tag v2.3.0
git push origin v2.3.0
```

The zip lands on the [releases page](https://github.com/DRKGTR36/YT-Music-Lyrics/releases) as `ytm-dual-column-lyrics.zip`, and the download links above point at it. The version in `manifest.json` should match the tag.

## Want to help?

Pull requests are welcome - have a look at [CONTRIBUTING.md](CONTRIBUTING.md). The community rules are in [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

Good places to start:

- Tracks where the lyrics are a beat off.
- YouTube Music markup changes that break the fallback reader.
- Styling and accessibility in the panel or the fullscreen overlay.

## Credits

- Lyrics come from [LRCLIB](https://lrclib.net). Thanks to everyone who has contributed timings there.
- YouTube Music is a trademark of Google LLC. This project is not affiliated with or endorsed by Google.

## License

[MIT](LICENSE).
