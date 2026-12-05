/*
 * YouTube DOM adapter for AI Label Skipper.
 *
 * All knowledge about YouTube's markup lives here: selectors, detector
 * strategies, Shorts viewport geometry and the one-item scroll. If YouTube
 * changes its DOM, this is the file to update. Attached to
 * globalThis.YTAI.youtube.
 */
(function (root, factory) {
  "use strict";
  const core = root.YTAI && root.YTAI.core;
  if (!core) return;
  const api = factory(core);
  if (typeof module === "object" && module.exports) module.exports = api;
  root.YTAI = root.YTAI || {};
  root.YTAI.youtube = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (core) {
  "use strict";

  const CONTAINER_SELECTOR = "#shorts-container";
  const REEL_SELECTOR = ".reel-video-in-sequence-new";
  const WATCH_SCOPE_SELECTOR = "ytd-watch-metadata";

  /**
   * Detector strategies, in priority order. Each returns all candidate elements;
   * visibility and viewport filtering is applied by findSignals().
   */
  const DETECTORS = [
    {
      name: "aria-label",
      strong: true,
      findAll(scope) {
        const nodes = scope.querySelectorAll(
          "badge-shape[aria-label], button[aria-label], [role='button'][aria-label]"
        );
        return Array.from(nodes).filter((el) => core.isAiLabel(el.getAttribute("aria-label")));
      },
    },
    {
      name: "metapanel-chip",
      strong: true,
      when: ({ pageType }) => pageType === "shorts",
      findAll(scope) {
        const nodes = scope.querySelectorAll(
          "yt-reel-metapanel-view-model button, yt-reel-metapanel-view-model [role='button']"
        );
        return Array.from(nodes).filter((el) => core.isAiChipText(el.textContent));
      },
    },
    {
      name: "disclosure-link",
      strong: false,
      findAll(scope) {
        return Array.from(scope.querySelectorAll('a[href*="youtube/answer/15447836"]'));
      },
    },
  ];

  function getPageInfo() {
    return core.parseLocation(location.pathname, location.search);
  }

  const isShortsPage = () => getPageInfo().pageType === "shorts";
  const isWatchPage = () => getPageInfo().pageType === "watch";

  function getShortsContainer() {
    return document.querySelector(CONTAINER_SELECTOR);
  }

  function getScope(pageType) {
    if (pageType === "shorts") return document.querySelector(CONTAINER_SELECTOR);
    if (pageType === "watch") return document.querySelector(WATCH_SCOPE_SELECTOR) || document.body;
    return null;
  }

  function getReels(container) {
    return Array.from(container.querySelectorAll(REEL_SELECTOR));
  }

  /** True when the element belongs to the Short that is currently snapped in. */
  function isInShortsViewport(el, container) {
    if (!container || !el.isConnected) return false;
    if (el.getClientRects().length === 0) return false;

    const c = container.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;

    return r.top >= c.top - 8 && r.bottom <= c.bottom + 8;
  }

  function findSignals(scope, pageType) {
    const signals = [];
    const container = pageType === "shorts" ? getShortsContainer() : null;
    const hostSelector = `#${core.WIDGET_HOST_ID}`;

    const consider = (el, strong, detector) => {
      if (!el || el.closest(hostSelector)) return;
      if (signals.some((signal) => signal.el === el)) return;
      if (!el.getClientRects().length) return;
      if (pageType === "shorts" && !isInShortsViewport(el, container)) return;
      signals.push({ el, strong, detector });
    };

    for (const detector of DETECTORS) {
      if (detector.when && !detector.when({ pageType })) continue;
      for (const el of detector.findAll(scope, { pageType })) {
        consider(el, detector.strong, detector.name);
      }
    }
    return signals;
  }

  function pickSignal(signals) {
    return signals.find((signal) => signal.strong) || signals[0] || null;
  }

  function findReelFor(el) {
    return (
      (el && (el.closest(REEL_SELECTOR) || el.closest("ytd-reel-video-renderer"))) || null
    );
  }

  function findCurrentReel(container, reels) {
    const c = container.getBoundingClientRect();
    const middle = c.top + c.height / 2;
    return (
      reels.find((reel) => {
        const r = reel.getBoundingClientRect();
        return r.top <= middle && r.bottom >= middle;
      }) || null
    );
  }

  /**
   * Initiates a one-item scroll on the Shorts feed. Returns null when the feed
   * cannot be located; otherwise the information needed to verify movement.
   */
  function skipToNextShort(signalEl) {
    const container = getShortsContainer();
    if (!container) return null;

    const reels = getReels(container);
    if (reels.length === 0) return null;

    const reel = findReelFor(signalEl) || findCurrentReel(container, reels) || reels[0];
    if (!reel) return { notReady: true };

    const index = reels.indexOf(reel);
    const offsets = reels.map((item) => item.offsetTop);
    const delta = core.skipDelta(offsets, index, container.clientHeight);

    const startTop = container.scrollTop;
    const maxTop = Math.max(0, container.scrollHeight - container.clientHeight);
    const target = Math.min(startTop + delta, maxTop);

    // The feed is virtualized: right after load only the visible reel may be
    // mounted, so there is no room to scroll a whole Short. Scroll to the end of
    // what is mounted (which makes YouTube append the next reel) and flag the
    // attempt so the caller retries instead of blacklisting the video.
    const short = target - startTop < Math.min(delta, container.clientHeight) * 0.5;
    if (short && maxTop - startTop < 8) return { notReady: true };

    scrollContainer(container, target);

    return { container, reel, startTop, target, notReady: short };
  }

  function scrollContainer(container, target) {
    try {
      container.scrollTo({ top: target, behavior: "smooth" });
    } catch {
      container.scrollTop = target;
    }

    // Some browsers ignore smooth scrolling in background tabs.
    window.setTimeout(() => {
      try {
        if (Math.abs(container.scrollTop - target) > 4) container.scrollTop = target;
      } catch {
        /* ignore */
      }
    }, 500);
  }

  return {
    CONTAINER_SELECTOR,
    REEL_SELECTOR,
    DETECTORS,
    getPageInfo,
    isShortsPage,
    isWatchPage,
    getShortsContainer,
    getScope,
    getReels,
    isInShortsViewport,
    findSignals,
    pickSignal,
    findReelFor,
    findCurrentReel,
    skipToNextShort,
  };
});
