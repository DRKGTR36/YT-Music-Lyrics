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
node --check background.js
node --check tests/layout-check.js
node -e "JSON.parse(require('fs').readFileSync('manifest.json','utf8'))"
node tests/layout-check.js
```

The last one opens a headless Chrome, loads the real extension code, and checks that no lyric line gets cut off and that the highlighted line lands exactly in the middle. It needs Chrome or Chromium installed; if it cannot find one it says `SKIP` and passes anyway.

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
