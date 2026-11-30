# YTM Dual Column Lyrics

YouTube Music shows you a lyrics tab. Half the time it is static text that never moves, and the rest of the time it is missing entirely.

This extension fixes that. It pulls synced lyrics from [LRCLIB](https://lrclib.net), lines them up with the audio, and puts the one you are singing along with right in the middle of the panel where your eyes already are. For music videos it also throws a clean fullscreen subtitle overlay on top.

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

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

### From source

1. Clone this repository.
2. Open `chrome://extensions`.
3. Turn on **Developer mode** (top right).
4. **Load unpacked**, pick this folder.
5. Go to <https://music.youtube.com> and play something.

### Firefox

`manifest.json` is set up for Chromium. For Firefox, load `manifest.firefox.json` instead - it declares the background script the way Firefox wants it for MV3.

### Chrome Web Store

Not up yet. Watch the releases for a `.zip` you can drag straight into `chrome://extensions`.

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
├── manifest.json         # Chromium manifest (MV3)
├── manifest.firefox.json # Same thing, Firefox flavour
├── background.js         # Background worker: asks LRCLIB for lyrics
├── content.js            # The extension: parsing, syncing, panel, fullscreen
├── styles.css            # Panel, overlay, transitions
└── tests/
    └── layout-check.js   # Checks the panel renders the way it should
```

Load the folder unpacked and hit reload in `chrome://extensions` after every change.

### Checks

```bash
node --check content.js
node --check background.js
node --check tests/layout-check.js
node -e "JSON.parse(require('fs').readFileSync('manifest.json','utf8'))"
node tests/layout-check.js
```

The last one spins up a headless Chrome, loads the actual extension code into a fake YouTube Music page, and checks that no lyric line gets clipped and that the highlighted line sits dead centre. It writes a screenshot into a temporary folder that disappears with the session, so nothing ends up in the repository.

If it cannot find Chrome or Chromium it prints `SKIP` and passes anyway.

CI runs the same checks on every pull request.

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
