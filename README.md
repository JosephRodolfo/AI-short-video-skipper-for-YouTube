# AI Label Skipper (Firefox + Chrome)

Unofficial extension that finds YouTube's **"Made with AI"** disclosure and
gets AI-labeled Shorts out of your way automatically. Not affiliated with
YouTube or Google. Ships for **Firefox (AMO)** and **Chrome/Edge (CWS)** from the
same source.

- **Shorts:** when the Short on screen carries YouTube's AI label, the feed is
  scrolled to the next Short (no click needed) and a short toast confirms it.
- **Regular videos:** shows a clear "Made with AI" banner over the player. It
  never navigates away from a watch page on its own.
- **Popup:** shows whether the current video is labeled, lets you turn auto-skip
  or the watch-page warning off, and counts how many Shorts were skipped this
  session.

## Install (development / temporary)

Requires Firefox 140 or newer (the manifest uses the built-in
`data_collection_permissions` declaration: no data is collected).

1. Open `about:debugging#/runtime/this-firefox` in Firefox.
2. Click **Load Temporary Add-on…**.
3. Select `manifest.json` in this folder.

Then open any YouTube Short or video. Temporary add-ons are removed when Firefox
restarts. For permanent installation the add-on has to be signed (Mozilla Add-ons
/ `web-ext sign`), or you can use a Developer Edition build with
`xpinstall.signatures.required` set to `false`.

## What the label looks like in the DOM

Inspected on `youtube.com` (December 2026). The badge is a real element, so no
image/OCR guessing is needed:

```html
<!-- Shorts: inside yt-reel-metapanel-view-model -->
<button aria-label="AI: Content was made with AI">
  <div class="…icon…">…</div>
  <div class="…buttonText…">AI</div>
</button>

<!-- Watch pages: inside ytd-watch-metadata -->
<badge-shape aria-label="AI: Content was made with AI">AI</badge-shape>

<!-- Both: the "How this was made" row links here (language independent) -->
<a href="https://support.google.com/youtube/answer/15447836">Made with AI</a>
```

`src/youtube.js` uses three signals, in order of strength:

1. an `aria-label` matching `Made with AI` / `Altered or synthetic` (English UI,
   plus the exact badge markup),
2. a structural fallback for Shorts: the metapanel chip whose visible text is
   exactly `AI` (works when the UI language is not English),
3. the `support.google.com/youtube/answer/15447836` link from the
   "How this was made" row.

Only signals **inside the currently snapped Short** count, so the pre-rendered
neighbouring Shorts (which YouTube keeps in the DOM) cannot trigger a false
skip. Skips are tracked per video id, so a recycled/reused reel element does not
suppress a later skip, and scrolling back to a skipped Short does not loop.

## Skipping behaviour

The Shorts feed (`#shorts-container`) is a scroll-snapped vertical list of
`.reel-video-in-sequence-new` items. The extension scrolls by exactly one reel
pitch, with a direct `scrollTop` fallback for browsers that ignore smooth
scrolling in background tabs. If no next item is rendered yet, it uses the pitch
of the last two known items.

A skip is only counted (and the toast only shown) after the feed verifiably
moved. If the expected containers cannot be found or the scroll cannot be
performed, the extension stays silent instead of claiming a skip it did not do.

## Where the skip history is stored

Skipped AI-labeled Shorts are remembered in the extension's own storage,
`browser.storage.local` — **not** the page's `window.localStorage`. Page storage
belongs to `youtube.com`, is readable/modifiable by the site, and is wiped with
site data. Extension storage is shared by the content script and the popup, and
is not exposed to the page.

One key is used:

```json
{ "skippedHistory": { "dhZYM1QC_m4": 1796411446496 } }
```

- **TTL:** 30 days (`HISTORY_TTL_DAYS`). Older entries are discarded.
- **Cap:** 1000 entries (`HISTORY_MAX`), oldest evicted first.
- **Lazy pruning:** on load, before every write, and whenever another tab
  changes the key. No timer is needed, so it still prunes after the browser has
  been closed for weeks.
- **Debounced, merged writes:** writes are batched (1.2 s) and read-merge-write,
  so multiple YouTube tabs do not clobber each other.
- Only the video id and a timestamp are stored. This lets the extension skip a
  known AI Short immediately on a later page load, before the badge renders.
- The popup shows how many entries are remembered and has a **Clear history**
  button (`YTAI_CLEAR_HISTORY` message).

Everything else is in memory only: `skippedVideoIds`, `skippedReels`,
`dismissedFor` and `skippedCount` reset when the page reloads.

## Files

```
manifest.json            Firefox MV3 manifest (single source of truth)
web-ext-config.mjs       dev-only file exclusions for web-ext
src/core.js              pure logic: policy, history, URL parsing (testable)
src/youtube.js           YouTube selectors and DOM adapter
src/widget.js            shadow-DOM banner and toast
src/content.js           orchestration, settings, storage, lifecycle
src/popup.html|css|js    toolbar popup and settings
tests/core.test.js       unit tests for the pure logic
tests/manifest.test.js   packaging/config contract tests
tests/chrome-build.test.js  asserts the Chrome manifest only drops Firefox keys
icons/                   generated PNG icons
scripts/make_icons.py    regenerates the icons (Pillow)
scripts/build-chrome.mjs prepares build/chrome (strips Firefox-only keys)
.github/workflows/canary.yml      scheduled live canary (Firefox + Chrome)
.github/workflows/canary-fix.yml  manual AI repair (workflow_dispatch only)
.github/workflows/ci.yml          unit tests + lint + packaging on push/PR
canary/                  Selenium canary, curated test videos, fixer
REVIEWER_NOTES.md        copy-paste notes for the AMO reviewer field
PRIVACY.md               privacy policy
LICENSE                  MPL-2.0
screenshots/             AMO listing screenshots
screenshots/store/       1280x800 screenshots for the Chrome Web Store
```

Regenerate icons with:

```bash
python3 scripts/make_icons.py
```

## Architecture

Content scripts load in manifest order and share an isolated-world namespace,
`globalThis.YTAI`:

- `core.js` — pure, deterministic functions: URL/video-id parsing, label
  regexes, history prune/merge/cap, skip-distance maths, skip verification and
  the Shorts decision table. No DOM, no timers; unit-tested under Node.
- `youtube.js` — the only module that knows YouTube markup: detector strategies,
  viewport checks, reel lookup and the one-item scroll.
- `widget.js` — the shadow-DOM banner/toast. UI only.
- `content.js` — orchestration: state, settings, persistence, messaging, SPA
  lifecycle and the scan loop.

If YouTube changes its DOM, edit `youtube.js`. If behaviour changes, edit
`core.js` and its tests.

## Tests

```bash
node --test tests/*.test.js
```

The `ci` workflow runs these tests, syntax-checks every module, and runs
`web-ext lint` on pushes and pull requests.

## Privacy

No data leaves the browser. Two settings and a local skip history (video IDs and
timestamps, 30-day TTL, 1000-entry cap, clearable from the popup) live in
`browser.storage.local`. The manifest declares
`data_collection_permissions: { "required": ["none"] }`. See
[PRIVACY.md](PRIVACY.md).

## Screenshots

- `screenshots/shorts-toast.png` — toast after skipping a labeled Short
- `screenshots/watch-banner.png` — warning banner on a watch page

## Notes for AMO reviewers

See [REVIEWER_NOTES.md](REVIEWER_NOTES.md) for copy-paste notes covering the test
URL, permission justification, data handling, and expected behavior.

## Build packages (AMO + Chrome Web Store)

`manifest.json` stays the single source of truth; the Chrome build is generated
from it so the two can never drift (enforced by `tests/chrome-build.test.js`).

Firefox (prints `dist/ai_label_skipper-<version>.zip`):

```bash
web-ext build --overwrite-dest --artifacts-dir dist
```

Chrome / Edge:

```bash
node scripts/build-chrome.mjs   # writes build/chrome with a Chrome-safe manifest
VERSION=$(node -p "require('./manifest.json').version")
web-ext build --no-config-discovery --source-dir build/chrome \
  --artifacts-dir dist --filename "ai_label_skipper-$VERSION-chrome.zip"
```

The only differences in the Chrome manifest are the removal of
`browser_specific_settings` (the AMO identity plus `data_collection_permissions`)
and the addition of `minimum_chrome_version: "116"`. Everything else — MV3,
`storage` + `activeTab`, the content-script list, the popup — is identical.

Chrome Web Store checklist:

- Upload `dist/*-chrome.zip`, not the Firefox zip.
- One-time $5 developer registration, 2FA and verified email required.
- Screenshots must be `1280x800` or `640x400` — use `screenshots/store/`.
- Privacy practices tab: single purpose (skip AI-labeled Shorts), justify
  `storage`, `activeTab` and `youtube.com` access, declare **no** data
  collection, and no remote code.
- Every update is re-reviewed, so bump `version` in `manifest.json` per release.
- Edge and Opera accept the same Chrome zip.

## Canary monitoring

`.github/workflows/canary.yml` runs every 6 hours (and on demand). It builds the
extension twice and drives **two real browsers** in a matrix — Firefox and
Chrome — installing the add-on, opening the Shorts listed in
`canary/videos.json`, and asserting that:

0. **the fixture itself is usable** (`--preflight`): a browser *without* the
   extension loads the curated Short, sees the AI label, finds at least two
   mounted reels, and proves a plain script scroll advances the feed. Failing
   this exits 2 with stage `fixture`, so a bad rig is never blamed on the add-on.
1. an independent check still finds YouTube's AI label on the page,
2. the feed actually advanced — the URL's video id changed, or the skip toast
   appeared (the id is the anchor, because the extension may skip before any
   snapshot can be taken),
3. the watch-page warning banner appears (best effort; inconclusive if the watch
   page never exposes the label),
4. every external link shipped in the built zip (popup footer, banner "What this
   label means") still resolves. A 404/410 or DNS/TLS failure fails the run with
   stage `links` and is appended to the canary issue as a *Dead links* section;
   bot-protected responses (401/403/429) are listed but not treated as dead.

The Firefox leg also re-runs `web-ext lint` (the same validator AMO runs on
upload) before building, so a packaging regression fails within six hours instead
of at submission time.

If none of the curated videos shows the label any more, the run fails with stage
`test-data` (update `canary/videos.json`) instead of blaming the extension. On
failure it uploads a screenshot plus DOM dump and opens/comments a single
`canary` issue with one section per failing browser; on recovery it closes that
issue.

Chrome is driven by **Chrome for Testing** (`setup-chrome`), because branded
Chrome 137+ ignores `--load-extension`. Chrome is loaded from the unpacked
`build/chrome` directory, so the Chrome leg skips the zip-based link probe
(`--skip-links`); the Firefox leg still checks the shipped links.

Optional repository secrets:

- `NTFY_TOPIC` — [ntfy.sh](https://ntfy.sh) topic for phone push notifications
- `HEALTHCHECK_URL` — dead-man's-switch URL pinged after a successful run

How alerts reach you:

- **GitHub issue (always):** a failed run opens or comments on an issue labeled
  `canary`. Issues are **left unassigned** so no email is triggered; set the
  `ALERT_ASSIGNEE` repository variable to opt into assignment emails. The issue
  is closed automatically once the canary passes again.
- **Push (optional):** subscribe to your ntfy topic on a phone; the workflow
  pushes the failure stage and run URL.
- **Dead-man's switch (optional):** a missed Healthchecks ping alerts you if the
  workflow stops running at all (for example if GitHub disables the schedule).
- GitHub Actions failure emails are not sent to the repository owner for
  scheduled runs, so the issue (or ntfy/Healthchecks) is the reliable channel.


Run it locally:

```bash
python3 -m pip install selenium

# Firefox (zip install)
web-ext build --overwrite-dest --artifacts-dir dist
xvfb-run -a python3 canary/canary.py dist/*.zip --browser firefox

# Chrome (unpacked directory, Chrome for Testing)
node scripts/build-chrome.mjs
CHROME_PATH=/path/to/chrome-linux64/chrome \
  xvfb-run -a python3 canary/canary.py --browser chrome --extension-dir build/chrome --skip-links
```

Use `xvfb-run` (headed browsers). Headless Firefox can render only one Short in
the feed, which makes the skip check inconclusive; the workflow uses Xvfb too.
Add `--skip-links` to skip the external-link probe (useful offline).

Notes:

- Scheduled workflows only run on the repository's default branch and GitHub
  disables them after ~60 days without repository activity.
- To add a test video: confirm the label manually, add its ID and verification
  date to `canary/videos.json`.
- The canary is intentionally separate from the extension: no telemetry is
  added to the add-on.

## Manual AI fix (optional)

`.github/workflows/canary-fix.yml` is **manual only** (`workflow_dispatch`). It
never runs on a schedule or on failure, so the 6-hourly canary costs no AI
tokens. When you decide a canary issue deserves an attempt:

1. Actions → **canary-fix** → **Run workflow**.
2. Enter the failed canary **run ID** (from the issue or Actions URL) and
   optionally the issue number.
3. Leave `dry_run` on to validate without pushing, or turn it off to open a
   draft PR.

What it does: downloads `canary-artifacts`, sends the failure JSON, DOM dump, and
the extension modules to a DeepSeek-compatible chat API, and accepts only a
minimal patch to `src/youtube.js`, `src/content.js`, `src/core.js`, or
`src/widget.js`. It rejects manifest/permission changes, new network or
`eval`/`innerHTML` code, and oversized patches; then runs `node --check` and
`web-ext lint` before pushing a `canary-fix/run-<id>` branch and opening a draft
PR. It never merges and never touches `main` directly.

Setup:

- Repository secret `DEEPSEEK_API_KEY` (required).
- Optional variable `DEEPSEEK_BASE_URL` (default `https://api.deepseek.com`).
- Optional secret `CANARY_FIX_TOKEN`: a fine-grained PAT with **Actions:
  read**, **Contents: write**, **Pull requests: write**, and **Issues: write**.
  Without it, GitHub's `GITHUB_TOKEN` opens the PR, but events it creates do not
  trigger other workflows (so PR checks may not run automatically).

The workflow sends the failure DOM and source code to the configured API
provider. No user data is involved.

## License

MPL-2.0. See [LICENSE](LICENSE).

## Limitations

- It depends on YouTube's current DOM. If YouTube renames the badge's
  `aria-label` or the metapanel classes, update the detectors in
  `src/youtube.js`.
- The AI disclosure is provided by YouTube/uploaders. A missing label does not
  prove a video is not AI-generated.
- Desktop `youtube.com` only (not `m.youtube.com`, not the YouTube apps).
