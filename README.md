# YTM Dual Column Lyrics

YouTube Music shows you a lyrics tab. Half the time it is static text that never moves, and the rest of the time it is missing entirely.

This extension fixes that. It pulls synced lyrics from [LRCLIB](https://lrclib.net), lines them up with the audio, and puts the one you are singing along with right in the middle of the panel where your eyes already are. For music videos it also throws a clean fullscreen subtitle overlay on top.

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Latest release](https://img.shields.io/github/v/release/DRKGTR36/YT-Music-Lyrics?label=download)](https://github.com/DRKGTR36/YT-Music-Lyrics/releases/latest)

## Download

**[Download ytm-dual-column-lyrics.zip](https://github.com/DRKGTR36/YT-Music-Lyrics/releases/latest/download/ytm-dual-column-lyrics.zip)**

Unzip it and load the folder. It runs in Chrome, Edge, Brave, Opera and Firefox from the same files.

The link always points at the newest release. All of them: <https://github.com/DRKGTR36/YT-Music-Lyrics/releases>

## What you get

- **Synced lyrics that actually follow the song.** Seven lines, the current one in the middle, everything dimming in and out around it. Click any line to jump the song there.
- **The active line lands exactly in the middle.** Not "close enough" - it sits on the eye level, and it stays there from a narrow window up to a wide desktop.
- **Nothing gets cut off.** The text sizes itself to the width of the column, so a long French verse wraps instead of running off the edge.
- **A column of its own.** Lyrics in the middle, artist/album/source above, sync controls below. Nothing moves when the lyrics scroll.
- **Info on tap.** Drag the little grip at the top (or scroll on it) and the artist, album and source slide down. Push it back up and they disappear.
- **Timing that you control.** `-0.5s` and `+0.5s` nudge the lyrics per track, and the setting sticks for that song.
- **Instrumental breaks marked.** Long gaps in the lyrics get a note instead of a frozen line.
- **Duets that read properly.** When the singing changes hands, the lines shift left and right so you can tell the two voices apart.
- **Fullscreen subtitles.** Three lines: the one before, dimmed, the current one, bright, and the one after, dimmed. The two quiet lines are the same size as each other. Toggle it with the `Lirik: ON/OFF` pill. In fullscreen the player bar gets out of the way, and the lyrics move up when it comes back so they never sit under it.
- **The player bar gets out of the way** in fullscreen and comes back when you hover near the bottom.
- **The background takes the colour of the cover art.** The whole tab of YouTube Music glows in the colours of the artwork of the song that is playing, the way Apple Music does it. The light runs through the top bar, the sidebar, the player and the player bar without a seam. For a music video the light follows the picture on the screen, blurred and soft, and it keeps up with it frame by frame. It fades from one song to the next instead of blinking.
- **The sidebar is the one of YouTube Music, and it is part of the light.** It keeps the width, the entries and the drawer of YouTube Music, so nothing is missing and nothing is in the way. The only thing the extension does is take the background away, so the colour of the song runs through it without a break and without a line at its edge.
- **The player bar stays.** It is where the picture of the track is, so it is what the light is built around. It turns more solid when the cursor comes near it, and it keeps its own background on the rest of the site.
- **A proper answer when there are no lyrics.** Instead of an empty panel or a line stuck forever, you get "Lirik tidak tersedia untuk lagu ini." - in the tab and in fullscreen.
- **A settings page.** Hide the sidebar, hide the bottom bar, or turn the ambient light off. The page also counts how many songs got synced lyrics and shows the last ten with the time. Nothing is added to the YouTube Music page itself. Click the icon of the extension to get the small version of it, so the tab of YouTube Music stays visible while you change things.

## Install it

### Chrome, Edge, Brave, Opera

1. Download the `.zip` from the [download link above](https://github.com/DRKGTR36/YT-Music-Lyrics/releases/latest/download/ytm-dual-column-lyrics.zip) - or from the [latest release page](https://github.com/DRKGTR36/YT-Music-Lyrics/releases/latest).
2. Unzip it somewhere you will keep it.
3. Open `chrome://extensions`.
4. Turn on **Developer mode** (top right).
5. **Load unpacked**, pick the folder you unzipped.
6. Go to <https://music.youtube.com> and play something.

The zip holds `manifest.json`, `content.js`, `styles.css`, the small settings window (`popup.html`, `popup.css`) and the wide settings page (`options.html`, `options.js`, `options.css`). Nothing else is needed at runtime.

### Firefox

Same folder, same steps - just point **Load Temporary Add-on** at `manifest.json`. The extension has no background script, so there is nothing that works in one browser and not the other.

1. Download the `.zip` from the [download link above](https://github.com/DRKGTR36/YT-Music-Lyrics/releases/latest/download/ytm-dual-column-lyrics.zip) - or from the [latest release page](https://github.com/DRKGTR36/YT-Music-Lyrics/releases/latest).
2. Unzip it.
3. Open `about:debugging#/runtime/this-firefox`.
4. **Load Temporary Add-on** and pick `manifest.json` in the folder you unzipped.
5. Go to <https://music.youtube.com> and play something.

> The temporary add-on goes away when Firefox closes. For a permanent install you need a signed `.xpi` - that is a Mozilla requirement, not a limitation of this extension. Build the `.xpi` by zipping the same files and signing it through [addons.mozilla.org](https://addons.mozilla.org).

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
| Hide the sidebar or the bottom bar | The small window from the icon of the extension. The **Options** entry of the extension menu opens the wide page with the same switches |
| Turn the ambient light off | The same settings page, **Efek ambience** |
| See how many songs got synced lyrics | The same settings page, **Statistik**. It counts the songs and shows the last ten with the time |

## Working on it

Plain JavaScript. No build step, no dependencies, no framework.

```text
YT-Music-Lyrics/
├── manifest.json         # Works in Chrome and Firefox
├── content.js            # The extension: parsing, syncing, panel, fullscreen
├── styles.css            # Panel, overlay, transitions
├── popup.html            # The small settings window of the icon
├── popup.css
├── options.html          # The wide settings page
├── options.js            # Reads and writes the settings
├── options.css
└── tests/
    ├── layout-check.js   # Checks the panel renders the way it should
    └── firefox-check.js  # Installs into Firefox and checks it works
```

Load the folder unpacked and hit reload in `chrome://extensions` after every change.

### Checks

```bash
node --check content.js
node --check options.js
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
