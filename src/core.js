/*
 * Pure logic for AI Label Detector for YouTube.
 *
 * No DOM, no browser APIs, no timers. Everything here is deterministic and
 * unit-testable under Node (see tests/core.test.js). Attached to
 * globalThis.YTAI.core for content-script use.
 */
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.YTAI = root.YTAI || {};
  root.YTAI.core = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const HISTORY_KEY = "skippedHistory";
  const HISTORY_TTL_DAYS = 30;
  const HISTORY_MAX = 1000;
  const HISTORY_TTL_MS = HISTORY_TTL_DAYS * 24 * 60 * 60 * 1000;
  const WIDGET_HOST_ID = "ytai-detector-host";

  const DEFAULTS = Object.freeze({ autoSkip: true, warnOnWatch: true });

  const AI_LABEL_RE = /(made with ai|altered or synthetic|synthetic content|generative ai)/i;

  function isAiLabel(label) {
    return AI_LABEL_RE.test(label || "");
  }

  function isAiChipText(text) {
    return (text || "").trim() === "AI";
  }

  /** Pure URL parsing: pathname + search -> page type and video id. */
  function parseLocation(pathname, search) {
    if (pathname.startsWith("/shorts/")) {
      return { pageType: "shorts", videoId: pathname.split("/")[2] || "" };
    }
    if (pathname === "/watch") {
      const params = new URLSearchParams(search || "");
      return { pageType: "watch", videoId: params.get("v") || "" };
    }
    return { pageType: "other", videoId: "" };
  }

  function historyCutoff(now = Date.now()) {
    return now - HISTORY_TTL_MS;
  }

  /** Drops expired entries and enforces the size cap. Map order = oldest first. */
  function pruneHistory(map, now = Date.now()) {
    const cutoff = historyCutoff(now);
    for (const [id, at] of map) {
      if (typeof at !== "number" || at < cutoff) map.delete(id);
    }
    while (map.size > HISTORY_MAX) {
      map.delete(map.keys().next().value);
    }
    return map;
  }

  function mergeHistory(map, entries, now = Date.now()) {
    if (!entries || typeof entries !== "object") return map;
    const cutoff = historyCutoff(now);
    for (const [id, at] of Object.entries(entries)) {
      if (!id || typeof at !== "number" || at < cutoff) continue;
      const existing = map.get(id);
      if (!existing || existing < at) map.set(id, at);
    }
    return pruneHistory(map, now);
  }

  /** Records an AI-labeled video. Re-inserts so the newest entry is last. */
  function rememberSkipped(map, videoId, now = Date.now()) {
    if (!videoId) return map;
    map.delete(videoId);
    map.set(videoId, now);
    return pruneHistory(map, now);
  }

  function historyToObject(map) {
    return Object.fromEntries(map);
  }

  /**
   * Distance to scroll by one Short. `offsets` are the reels' offsetTop values
   * in DOM order and `index` is the active reel.
   */
  function skipDelta(offsets, index, fallbackHeight) {
    let delta = 0;
    if (index >= 0 && offsets[index + 1] != null) {
      delta = offsets[index + 1] - offsets[index];
    } else if (offsets.length >= 2) {
      delta = offsets[offsets.length - 1] - offsets[offsets.length - 2];
    }
    if (!delta) delta = fallbackHeight || 1;
    return delta;
  }

  /** Whether a skip attempt actually moved the feed or changed the URL. */
  function verificationSucceeded({ connected, startTop, currentTop, urlBefore, urlAfter }) {
    if (!connected) return urlAfter !== urlBefore;
    return currentTop !== startTop || urlAfter !== urlBefore;
  }

  /**
   * Shorts behaviour policy. Returns "skip", "warn", or "none".
   * Kept pure so the decision table can be tested without a browser.
   */
  function shortsDecision({
    autoSkip,
    hasSignal,
    knownSkipped,
    alreadyHandled,
    skipFailed,
    justSkipped,
  }) {
    if (!hasSignal && !knownSkipped) return "none";
    if (autoSkip && skipFailed) return "none";
    if (autoSkip && !alreadyHandled) return "skip";
    if (!autoSkip) return "warn";
    if (alreadyHandled && hasSignal && !justSkipped) return "warn";
    return "none";
  }

  return {
    HISTORY_KEY,
    HISTORY_TTL_DAYS,
    HISTORY_MAX,
    HISTORY_TTL_MS,
    WIDGET_HOST_ID,
    DEFAULTS,
    AI_LABEL_RE,
    isAiLabel,
    isAiChipText,
    parseLocation,
    historyCutoff,
    pruneHistory,
    mergeHistory,
    rememberSkipped,
    historyToObject,
    skipDelta,
    verificationSucceeded,
    shortsDecision,
  };
});
