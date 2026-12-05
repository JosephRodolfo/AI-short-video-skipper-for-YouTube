"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const core = require("../src/core.js");

const NOW = Date.UTC(2026, 11, 5);
const DAY = 24 * 60 * 60 * 1000;

function mapOf(entries) {
  return new Map(Object.entries(entries));
}

test("parseLocation detects Shorts, watch and other pages", () => {
  assert.deepEqual(core.parseLocation("/shorts/abc123", ""), {
    pageType: "shorts",
    videoId: "abc123",
  });
  assert.deepEqual(core.parseLocation("/watch", "?v=xyz789&t=5"), {
    pageType: "watch",
    videoId: "xyz789",
  });
  assert.deepEqual(core.parseLocation("/feed/subscriptions", ""), {
    pageType: "other",
    videoId: "",
  });
  assert.deepEqual(core.parseLocation("/shorts/", ""), { pageType: "shorts", videoId: "" });
});

test("isAiLabel matches YouTube's wording", () => {
  assert.equal(core.isAiLabel("AI: Content was made with AI"), true);
  assert.equal(core.isAiLabel("Altered or synthetic content"), true);
  assert.equal(core.isAiLabel("Made with AI"), true);
  assert.equal(core.isAiLabel("Made with a camera"), false);
  assert.equal(core.isAiLabel(""), false);
  assert.equal(core.isAiLabel(null), false);
});

test("isAiChipText only matches the Shorts chip", () => {
  assert.equal(core.isAiChipText(" AI "), true);
  assert.equal(core.isAiChipText("AI DOG"), false);
  assert.equal(core.isAiChipText(""), false);
});

test("historyCutoff honours the TTL", () => {
  assert.equal(core.historyCutoff(NOW), NOW - core.HISTORY_TTL_MS);
  assert.equal(core.HISTORY_TTL_DAYS, 30);
});

test("pruneHistory drops expired entries and caps the map", () => {
  const map = mapOf({
    fresh: NOW - DAY,
    stale: NOW - core.HISTORY_TTL_MS - 1,
  });
  core.pruneHistory(map, NOW);
  assert.deepEqual([...map.keys()], ["fresh"]);

  const big = new Map();
  for (let i = 0; i < core.HISTORY_MAX + 5; i += 1) {
    big.set(`v${i}`, NOW - i);
  }
  core.pruneHistory(big, NOW);
  assert.equal(big.size, core.HISTORY_MAX);
  assert.equal(big.has("v0"), false);
  assert.equal(big.has(`v${core.HISTORY_MAX + 4}`), true);
});

test("mergeHistory keeps the newest timestamp and ignores bad data", () => {
  const map = mapOf({ a: NOW - 2 * DAY, b: NOW - DAY });
  core.mergeHistory(
    map,
    {
      a: NOW,
      b: NOW - 2 * DAY,
      stale: NOW - core.HISTORY_TTL_MS - 1,
      bad: "yesterday",
      "": NOW,
    },
    NOW
  );
  assert.equal(map.get("a"), NOW);
  assert.equal(map.get("b"), NOW - DAY);
  assert.equal(map.has("stale"), false);
  assert.equal(map.has("bad"), false);
  assert.equal(map.has(""), false);
});

test("rememberSkipped refreshes the entry and moves it to the end", () => {
  const map = mapOf({ a: NOW - 2 * DAY, b: NOW - DAY });
  core.rememberSkipped(map, "a", NOW);
  assert.deepEqual([...map.keys()], ["b", "a"]);
  assert.equal(map.get("a"), NOW);
  assert.deepEqual(core.historyToObject(map), { b: NOW - DAY, a: NOW });
});

test("skipDelta uses the next reel, then the last pitch, then the viewport", () => {
  const offsets = [0, 592, 1184];
  assert.equal(core.skipDelta(offsets, 0, 400), 592);
  assert.equal(core.skipDelta(offsets, 1, 400), 592);
  assert.equal(core.skipDelta(offsets, 2, 400), 592);
  assert.equal(core.skipDelta([100], 0, 400), 400);
  assert.equal(core.skipDelta([], 0, 0), 1);
});

test("verificationSucceeded handles detached containers and URL changes", () => {
  const base = { startTop: 176, currentTop: 768, urlBefore: "a", urlAfter: "a" };
  assert.equal(core.verificationSucceeded({ ...base, connected: true }), true);
  assert.equal(core.verificationSucceeded({ ...base, currentTop: 176, connected: true }), false);
  assert.equal(
    core.verificationSucceeded({ ...base, connected: false, urlAfter: "b" }),
    true
  );
  assert.equal(
    core.verificationSucceeded({ ...base, connected: false, urlAfter: "a" }),
    false
  );
});

test("shortsDecision covers the policy table", () => {
  const base = {
    autoSkip: true,
    hasSignal: true,
    knownSkipped: false,
    alreadyHandled: false,
    skipFailed: false,
    justSkipped: false,
  };

  assert.equal(core.shortsDecision({ ...base, hasSignal: false, knownSkipped: false }), "none");
  assert.equal(core.shortsDecision({ ...base, skipFailed: true }), "none");
  assert.equal(core.shortsDecision(base), "skip");
  assert.equal(core.shortsDecision({ ...base, autoSkip: false }), "warn");
  assert.equal(
    core.shortsDecision({ ...base, alreadyHandled: true, justSkipped: true }),
    "none"
  );
  assert.equal(
    core.shortsDecision({ ...base, alreadyHandled: true, justSkipped: false }),
    "warn"
  );
  assert.equal(
    core.shortsDecision({ ...base, hasSignal: false, knownSkipped: true, alreadyHandled: true }),
    "none"
  );
});
