/*
 * Orchestration for AI Label Skipper.
 *
 * Wires the pure logic (core), the YouTube adapter (youtube) and the shadow UI
 * (widget) together. No selector or history maths lives here.
 */
(() => {
  "use strict";

  if (window.__ytAiLabelDetectorLoaded) return;
  window.__ytAiLabelDetectorLoaded = true;

  const root = globalThis.YTAI || {};
  const core = root.core;
  const youtube = root.youtube;
  const widget = root.widget;
  if (!core || !youtube || !widget) {
    console.warn("[AI Label Skipper] helper modules failed to load");
    return;
  }

  const api = typeof browser !== "undefined" ? browser : globalThis.chrome;
  const settings = { ...core.DEFAULTS };

  let skippedHistory = new Map();
  let historyFlushTimer = 0;

  const skippedReels = new WeakSet();
  const skippedVideoIds = new Set();
  const notReadySince = new Map();
  const NOT_READY_GIVE_UP_MS = 30000;
  const failedReels = new WeakSet();
  const skipFailedIds = new Set();
  const dismissedFor = new Set();

  let scanTimer = 0;
  let lastScanAt = 0;
  let lastSkipAt = 0;
  let skipInFlight = false;
  let skippedCount = 0;
  let detectedNow = false;

  /* ------------------------------------------------------------------ */
  /* Persisted history                                                   */
  /* ------------------------------------------------------------------ */

  function readStoredHistory() {
    if (!api || !api.storage || !api.storage.local || !api.storage.local.get) return null;
    try {
      const pending = api.storage.local.get({ [core.HISTORY_KEY]: {} });
      return pending && typeof pending.then === "function" ? pending : null;
    } catch {
      return null;
    }
  }

  function mergeHistory(entries) {
    core.mergeHistory(skippedHistory, entries);
  }

  function loadHistory() {
    const pending = readStoredHistory();
    if (!pending) return;
    pending
      .then((data) => {
        mergeHistory(data && data[core.HISTORY_KEY]);
        scheduleScan(0);
      })
      .catch(() => {});
  }

  function rememberSkipped(videoId) {
    if (!videoId) return;
    core.rememberSkipped(skippedHistory, videoId);
    scheduleHistoryFlush();
  }

  function scheduleHistoryFlush() {
    if (!api || !api.storage || !api.storage.local || !api.storage.local.set) return;
    window.clearTimeout(historyFlushTimer);
    historyFlushTimer = window.setTimeout(flushHistory, 1200);
  }

  function flushHistory(immediate = false) {
    if (!api || !api.storage || !api.storage.local) return;
    window.clearTimeout(historyFlushTimer);

    const write = (stored) => {
      mergeHistory(stored);
      try {
        const result = api.storage.local.set({
          [core.HISTORY_KEY]: core.historyToObject(skippedHistory),
        });
        if (result && typeof result.catch === "function") result.catch(() => {});
      } catch {
        /* ignore */
      }
    };

    if (immediate) {
      const pending = readStoredHistory();
      if (pending) pending.then((data) => write(data && data[core.HISTORY_KEY])).catch(() => {});
      else write(undefined);
      return;
    }
    write(undefined);
  }

  function clearHistory() {
    skippedHistory = new Map();
    const reset = () => {
      try {
        const result = api.storage.local.set({ [core.HISTORY_KEY]: {} });
        if (result && typeof result.catch === "function") result.catch(() => {});
      } catch {
        /* ignore */
      }
    };
    const pending = readStoredHistory();
    if (pending) pending.then(reset).catch(reset);
    else reset();
  }

  /* ------------------------------------------------------------------ */
  /* UI                                                                  */
  /* ------------------------------------------------------------------ */

  function showBanner(anchorEl, videoId, isShorts) {
    if (videoId && dismissedFor.has(videoId)) return;
    widget.showBanner({
      anchorEl,
      isShorts,
      onDismiss: () => {
        if (videoId) dismissedFor.add(videoId);
        widget.hideBanner();
      },
    });
  }

  const hideBanner = () => widget.hideBanner();
  const showToast = () => widget.showToast();
  const setDetected = (value) => {
    detectedNow = value;
  };

  /* ------------------------------------------------------------------ */
  /* Scanning                                                            */
  /* ------------------------------------------------------------------ */

  function scanNow() {
    lastScanAt = Date.now();

    const info = youtube.getPageInfo();
    if (info.pageType !== "shorts" && info.pageType !== "watch") {
      setDetected(false);
      hideBanner();
      return;
    }

    const scope = youtube.getScope(info.pageType);
    const signal = youtube.pickSignal(scope ? youtube.findSignals(scope, info.pageType) : []);

    if (info.pageType === "shorts") {
      evaluateShorts(signal, info.videoId);
    } else {
      evaluateWatch(signal, info.videoId);
    }
  }

  function evaluateShorts(signal, videoId) {
    if (skipInFlight) {
      hideBanner();
      return;
    }

    const hasSignal = Boolean(signal);
    const knownSkipped = Boolean(videoId && skippedHistory.has(videoId));
    if (!hasSignal && !knownSkipped) {
      setDetected(false);
      hideBanner();
      return;
    }
    setDetected(true);

    const container = youtube.getShortsContainer();
    const reels = container ? youtube.getReels(container) : [];
    const reel = signal
      ? youtube.findReelFor(signal.el)
      : container
      ? youtube.findCurrentReel(container, reels) || reels[0] || null
      : null;

    const reelSkipped = Boolean(
      reel && reel.__ytaiSkippedId && (!videoId || reel.__ytaiSkippedId === videoId)
    );
    const idSkipped = Boolean(videoId && skippedVideoIds.has(videoId));
    const alreadyHandled =
      reelSkipped || idSkipped || Boolean(reel && skippedReels.has(reel) && !reel.__ytaiSkippedId);
    const skipFailed =
      Boolean(videoId && skipFailedIds.has(videoId)) ||
      Boolean(!videoId && reel && failedReels.has(reel));
    const justSkipped = Date.now() - lastSkipAt < 1500;

    const action = core.shortsDecision({
      autoSkip: settings.autoSkip,
      hasSignal,
      knownSkipped,
      alreadyHandled,
      skipFailed,
      justSkipped,
    });

    if (action === "skip") {
      attemptSkip(signal, reel, videoId);
      return;
    }
    if (action === "warn") {
      showBanner(signal ? signal.el : null, videoId, true);
      return;
    }
    hideBanner();
  }

  function evaluateWatch(signal, videoId) {
    if (!signal) {
      setDetected(false);
      hideBanner();
      return;
    }
    setDetected(true);
    if (settings.warnOnWatch) showBanner(signal.el, videoId, false);
    else hideBanner();
  }

  function markSkipFailed(videoId, reel) {
    if (videoId) skipFailedIds.add(videoId);
    else if (reel) failedReels.add(reel);
  }

  function attemptSkip(signal, reel, videoId) {
    skipInFlight = true;
    hideBanner();

    const attempt = youtube.skipToNextShort(signal ? signal.el : null);
    if (!attempt) {
      skipInFlight = false;
      markSkipFailed(videoId, reel);
      return;
    }

    if (attempt.notReady) {
      // Virtualized feed: the reel below has not been mounted yet, so the scroll
      // above only nudged the loaded content. Keep retrying (quietly) for a good
      // while before giving up, because a slow load must not be mistaken for a
      // video that cannot be skipped.
      skipInFlight = false;
      const since = (videoId && notReadySince.get(videoId)) || Date.now();
      if (videoId) notReadySince.set(videoId, since);
      if (Date.now() - since < NOT_READY_GIVE_UP_MS) {
        scheduleScan(400);
        return;
      }
      markSkipFailed(videoId, reel);
      return;
    }

    const urlBefore = location.href;
    const movedNow = () =>
      core.verificationSucceeded({
        connected: Boolean(attempt.container && attempt.container.isConnected),
        startTop: attempt.startTop,
        currentTop: attempt.container ? attempt.container.scrollTop : attempt.startTop,
        urlBefore,
        urlAfter: location.href,
      });

    const finish = (moved) => {
      if (moved) {
        skippedCount += 1;
        lastSkipAt = Date.now();
        skippedReels.add(attempt.reel);
        if (videoId) {
          skippedVideoIds.add(videoId);
          attempt.reel.__ytaiSkippedId = videoId;
          rememberSkipped(videoId);
          notReadySince.delete(videoId);
        }
        showToast();
      } else {
        markSkipFailed(videoId, attempt.reel);
      }
      skipInFlight = false;
      scheduleScan(300);
    };

    window.setTimeout(() => {
      if (movedNow()) {
        finish(true);
        return;
      }
      try {
        if (attempt.container && attempt.container.isConnected) {
          attempt.container.scrollTop = attempt.target;
        }
      } catch {
        /* ignore */
      }
      window.setTimeout(() => finish(movedNow()), 300);
    }, 700);
  }

  function scheduleScan(delay = 300) {
    if (!youtube.isShortsPage() && !youtube.isWatchPage()) return;
    window.clearTimeout(scanTimer);
    const wait = Math.max(delay, 700 - (Date.now() - lastScanAt));
    scanTimer = window.setTimeout(scanNow, wait);
  }

  /* ------------------------------------------------------------------ */
  /* Status for the popup                                                */
  /* ------------------------------------------------------------------ */

  function buildStatus() {
    scanNow();
    const info = youtube.getPageInfo();
    return {
      ok: true,
      pageType: info.pageType,
      detected: detectedNow,
      autoSkip: settings.autoSkip,
      warnOnWatch: settings.warnOnWatch,
      skippedCount,
      rememberedCount: skippedHistory.size,
      historyDays: core.HISTORY_TTL_DAYS,
      lastSkipAt,
      url: location.href,
      title: document.title,
    };
  }

  if (api && api.runtime && api.runtime.onMessage) {
    // sendResponse + "return true" is the only form both engines honour:
    // Chrome ignores a listener's return value, Firefox accepts either.
    api.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (!message) return false;

      if (message.type === "YTAI_GET_STATUS") {
        try {
          sendResponse(buildStatus());
        } catch {
          sendResponse(null);
        }
        return true;
      }

      if (message.type === "YTAI_CLEAR_HISTORY") {
        clearHistory();
        skippedVideoIds.clear();
        sendResponse({ ok: true });
        return true;
      }

      return false;
    });
  }

  /* ------------------------------------------------------------------ */
  /* Settings                                                            */
  /* ------------------------------------------------------------------ */

  function loadSettings() {
    try {
      const stored = api && api.storage && api.storage.local && api.storage.local.get(core.DEFAULTS);
      if (stored && typeof stored.then === "function") {
        stored
          .then((values) => {
            if (!values) return;
            if (typeof values.autoSkip === "boolean") settings.autoSkip = values.autoSkip;
            if (typeof values.warnOnWatch === "boolean") settings.warnOnWatch = values.warnOnWatch;
            scheduleScan(0);
          })
          .catch(() => {});
      }
    } catch {
      /* storage unavailable (plain page context while testing) */
    }
  }

  if (api && api.storage && api.storage.onChanged) {
    api.storage.onChanged.addListener((changes, area) => {
      if (area !== "local") return;
      if (changes[core.HISTORY_KEY]) {
        const next = changes[core.HISTORY_KEY].newValue;
        if (!next || Object.keys(next).length === 0) {
          skippedHistory = new Map();
        } else {
          mergeHistory(next);
        }
        scheduleScan(0);
      }
      if (changes.autoSkip) settings.autoSkip = Boolean(changes.autoSkip.newValue);
      if (changes.warnOnWatch) settings.warnOnWatch = Boolean(changes.warnOnWatch.newValue);
      scheduleScan(0);
    });
  }

  /* ------------------------------------------------------------------ */
  /* Lifecycle                                                           */
  /* ------------------------------------------------------------------ */

  function onNavigation() {
    skipInFlight = false;
    hideBanner();
    scheduleScan(200);
    window.setTimeout(scanNow, 900);
    window.setTimeout(scanNow, 2200);
  }

  document.addEventListener("yt-navigate-start", () => hideBanner(), true);
  document.addEventListener("yt-navigate-finish", onNavigation, true);
  window.addEventListener("popstate", onNavigation);
  window.addEventListener("hashchange", onNavigation);

  let lastHref = location.href;
  const hrefWatcher = window.setInterval(() => {
    if (location.href !== lastHref) {
      lastHref = location.href;
      onNavigation();
    }
  }, 700);

  const observer = new MutationObserver(() => scheduleScan(350));
  observer.observe(document.documentElement, { childList: true, subtree: true });

  loadSettings();
  loadHistory();
  scheduleScan(800);

  window.addEventListener("unload", () => {
    observer.disconnect();
    window.clearInterval(hrefWatcher);
  });
})();
