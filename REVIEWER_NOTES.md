# Notes for AMO reviewers

> This build targets Firefox. The same source also produces a Chrome/Edge build
> (`node scripts/build-chrome.mjs`), which only drops the Firefox-only
> `browser_specific_settings` block and adds `minimum_chrome_version`. No code
> differs between the two packages.

## What the add-on does

Unofficial add-on. It reads the AI disclosure that YouTube renders on a video
(`aria-label="AI: Content was made with AI"`, or the "How this was made → Made
with AI" row) and:

- on **Shorts**, scrolls the feed to the next Short and shows a short toast;
- on **regular watch pages**, shows a warning banner over the player.

The badge is detected from the page DOM. There is no network access, no image
recognition, and no external service.

## Permissions

- `storage` — remembers two user settings and the local skip history (video IDs
  only, capped at 1000, pruned after 30 days, clearable from the popup).
- `activeTab` — lets the popup read the active tab's URL when the user opens it,
  so it can show whether the current video is labeled or report "not a YouTube
  page". It is not used for any other tab.
- Content-script host access: `www.youtube.com` and `youtube.com` only. No other
  subdomains (Studio, Music, mobile) are matched.

## Data collection

`browser_specific_settings.gecko.data_collection_permissions` declares
`"required": ["none"]`. Nothing is transmitted; the skip history stays in
`storage.local`. See `PRIVACY.md`.

## How to test

Test URL (a Short that YouTube labels "Made with AI"):

```
https://www.youtube.com/shorts/dhZYM1QC_m4
```

1. Install and open the URL. Within a moment the feed scrolls to the next Short
   and a toast says "AI-labeled Short skipped".
2. Open the toolbar popup: status shows "AI label detected" (or "AI-labeled
   Short skipped" for ~15 seconds), with a remembered-count and a Clear history
   button.
3. Turn off **Auto-skip AI-labeled Shorts**, reload the Short, and open it again:
   the Short is not skipped and the "Made with AI" banner is shown instead.
4. On a watch page for the same video (`https://www.youtube.com/watch?v=dhZYM1QC_m4`),
   the banner appears over the player; the add-on never navigates away.
5. Use **Clear history** in the popup; the counter disappears.

No sign-in is required. The add-on works on desktop YouTube only.

## Automatic scrolling

Scrolling past labeled Shorts is the advertised purpose of the add-on (like an
ad-blocker skipping an unwanted item). It can be turned off in the popup. Each
video is auto-skipped at most once per page load, the scroll stops at the end of
the feed, and pre-rendered neighbouring Shorts are excluded by a viewport check.
Skip success is verified: if the feed does not move or the expected containers
are missing, the add-on does nothing rather than showing a false success.

## Minimum version / lint warning

`strict_min_version` is 140 because the manifest uses the built-in
`data_collection_permissions` declaration (introduced in Firefox 140). The
remaining lint warning (`KEY_FIREFOX_ANDROID_UNSUPPORTED_BY_MIN_VERSION`) is
Android-specific; the add-on is desktop-only and does not declare
`gecko_android`.

## Code

Plain JavaScript split into four small modules (`core.js` for pure logic,
`youtube.js` for DOM selectors, `widget.js` for the shadow UI, `content.js` for
orchestration). No bundler, no minification, no third-party libraries, no
`eval`, no `new Function`, no `innerHTML`, no network APIs (`fetch`, XHR,
WebSocket). Extension UI is rendered in a shadow root.
