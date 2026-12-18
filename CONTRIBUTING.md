# Contributing to YTM Dual Column Lyrics

You spotted something, you fixed something, or you just want to help? Pull requests are welcome. This is a small extension with no build step, so getting in is easy and your change stays small.

## Get it running

1. Fork it, then clone your fork.
2. Open `chrome://extensions`, switch on **Developer mode**, and hit **Load unpacked** on the project folder.
3. Make your change and reload the extension from `chrome://extensions`.
4. Open <https://music.youtube.com> and play something. Try one track with synced lyrics and one without - both matter.

## Sending a pull request

1. Branch off `main`: `git checkout -b feature/short-description`.
2. One focused change per pull request. It is much easier to review, and it is much easier to merge.
3. Commit messages should say what changed, not what you did.
4. Run the checks below before you open it.
5. In the description, tell people what changed and how you verified it. A screenshot of the panel doing the thing helps more than a paragraph.

## Before you push

```bash
node --check content.js
node --check tests/layout-check.js
node --check tests/firefox-check.js
node -e "JSON.parse(require('fs').readFileSync('manifest.json','utf8'))"
node tests/layout-check.js
node tests/firefox-check.js
```

The last two open a real browser, load the actual extension code, and check that the lyric panel shows up and behaves. The first one uses Chrome, the second Firefox - both over their own debugging protocols, so a change that works in one and breaks the other gets caught here.

They need Chrome and Firefox installed. Without a browser they print `SKIP` and pass anyway.

## Two browsers, one manifest

The extension runs in Chrome and in Firefox from the same folder, and it has no background script. The content script asks the lyric source for the lyrics straight from the page - the source sends `access-control-allow-origin: *`, so nothing else is needed.

That is also the only way both browsers are happy. Chrome rejects `background.scripts` in Manifest V3 with "'background.scripts' requires manifest version of 2 or lower", and Firefox has no service worker in Manifest V3, so it rejects `background.service_worker` with "background.service_worker is currently disabled".

If you touch `manifest.json`, check both browsers still load it.

## Style

- Plain JavaScript, ES2020 or newer. No framework, no runtime dependencies, no build step.
- 2-space indent, double quotes, semicolons.
- Match the code around your change. Do not reformat lines you did not touch - it makes the diff harder to read than the change itself.
- Keep DOM selectors together where they already live. If YouTube Music changes its markup, update the fallback selectors in the same commit.
- Comments explain why, not what. If the code says it already, skip the comment.

## Found a bug?

Open an issue and include:

- Chrome version and operating system.
- The track (title and artist) that misbehaves.
- What you expected, and what actually happened.
- A screenshot or the console output, if the problem is visual.

## Reporting an issue

Open a confidential issue or contact the repository owner directly. Complaints get looked at, promptly and fairly.

## License

Contributions ship under the [MIT License](LICENSE).
