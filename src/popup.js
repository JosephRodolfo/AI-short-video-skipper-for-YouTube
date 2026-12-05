/* Popup logic for YouTube AI Label Detector. */

const api = typeof browser !== "undefined" ? browser : globalThis.chrome;
const DEFAULTS = { autoSkip: true, warnOnWatch: true };
const RECENT_SKIP_MS = 15000;

const statusEl = document.getElementById("status");
const titleEl = document.getElementById("status-title");
const textEl = document.getElementById("status-text");
const counterEl = document.getElementById("counter");
const clearHistoryEl = document.getElementById("clear-history");
const autoSkipEl = document.getElementById("auto-skip");
const warnWatchEl = document.getElementById("warn-watch");

function setStatus(state, title, text) {
  statusEl.dataset.state = state;
  titleEl.textContent = title;
  textEl.textContent = text;
}

async function loadOptions() {
  try {
    const stored = await api.storage.local.get(DEFAULTS);
    autoSkipEl.checked = Boolean(stored.autoSkip);
    warnWatchEl.checked = Boolean(stored.warnOnWatch);
  } catch {
    autoSkipEl.checked = DEFAULTS.autoSkip;
    warnWatchEl.checked = DEFAULTS.warnOnWatch;
  }
}

autoSkipEl.addEventListener("change", () => {
  api.storage.local.set({ autoSkip: autoSkipEl.checked }).catch(() => {});
});

warnWatchEl.addEventListener("change", () => {
  api.storage.local.set({ warnOnWatch: warnWatchEl.checked }).catch(() => {});
});

clearHistoryEl.addEventListener("click", async () => {
  let tab;
  try {
    [tab] = await api.tabs.query({ active: true, currentWindow: true });
  } catch {
    tab = null;
  }
  if (tab && tab.id) {
    try {
      await api.tabs.sendMessage(tab.id, { type: "YTAI_CLEAR_HISTORY" });
    } catch {
      /* no content script: nothing to clear in memory */
    }
  }
  clearHistoryEl.hidden = true;
  counterEl.hidden = false;
  counterEl.textContent = "Skip history cleared.";
});

async function refreshStatus() {
  let tab;
  try {
    [tab] = await api.tabs.query({ active: true, currentWindow: true });
  } catch {
    tab = null;
  }

  const url = tab && tab.url ? tab.url : "";

  if (!url || !/^https?:\/\/([^/]+\.)?youtube\.com\//.test(url)) {
    setStatus("unknown", "Not a YouTube page", "Open a YouTube Short or video to check it.");
    return;
  }

  if (!/^\/(shorts\/|watch)/.test(new URL(url).pathname)) {
    setStatus("unknown", "Not a video page", "Open a Short or a watch page to check for the AI label.");
    return;
  }

  let status = null;
  try {
    status = await api.tabs.sendMessage(tab.id, { type: "YTAI_GET_STATUS" });
  } catch {
    status = null;
  }

  if (!status || !status.ok) {
    setStatus(
      "error",
      "Reload the page",
      "The extension cannot see this tab yet. Reload YouTube and try again."
    );
    return;
  }

  const remembered = Number(status.rememberedCount) || 0;
  if (status.skippedCount > 0 || remembered > 0) {
    const parts = [];
    if (status.skippedCount > 0) {
      parts.push(
        status.skippedCount === 1
          ? "1 skipped this session"
          : `${status.skippedCount} skipped this session`
      );
    }
    if (remembered > 0) {
      parts.push(`${remembered} remembered (${status.historyDays} days)`);
    }
    counterEl.hidden = false;
    counterEl.textContent = `${parts.join(" · ")}.`;
    clearHistoryEl.hidden = remembered === 0;
  } else {
    counterEl.hidden = true;
    clearHistoryEl.hidden = true;
  }

  if (status.detected) {
    if (status.pageType === "watch") {
      setStatus("ai", "AI label detected", "This video is labeled by YouTube as made with AI.");
    } else {
      setStatus("ai", "AI label detected", "This Short is labeled as made with AI.");
    }
    return;
  }

  if (status.lastSkipAt && Date.now() - status.lastSkipAt < RECENT_SKIP_MS) {
    setStatus(
      "ai",
      "AI-labeled Short skipped",
      "The previous Short was labeled “Made with AI”, so it was scrolled past."
    );
    return;
  }

  setStatus("clean", "No AI label detected", "YouTube is not showing an AI disclosure on this video.");
}

loadOptions();
refreshStatus();
