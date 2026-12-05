# Privacy Policy — AI Label Detector for YouTube

Last updated: 2026-12-05

## Summary

This extension does not collect, transmit, sell, or share any data. Everything it
remembers stays inside your browser.

## What is stored locally

The extension uses `browser.storage.local` (extension storage, not the page's
`localStorage`) for:

- **Settings:** whether auto-skip is enabled and whether watch pages show the
  warning banner.
- **Skip history:** the 11-character IDs of Shorts that were skipped because
  YouTube labeled them "Made with AI", plus the time they were skipped. The list
  is capped at 1000 entries, entries older than 30 days are removed
  automatically, and it can be cleared at any time from the popup.

No page content, titles, channel names, account information, browsing history,
search terms, or personal identifiers are stored.

## What is transmitted

Nothing. The extension makes no network requests, contains no analytics,
telemetry, remote configuration, or remote code, and has no server component.

The only external URL is YouTube's own help page, which opens in a new tab only
when you click the "How YouTube labels AI content" link.

## Retention and control

- Use **Clear history** in the popup to delete the skip history immediately.
- Uninstalling the extension removes all of its stored data.

## Third parties

None.

## Contact

Open an issue on the project's repository.
