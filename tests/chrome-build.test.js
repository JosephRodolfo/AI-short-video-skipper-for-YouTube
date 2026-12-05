import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const { chromeManifest, MIN_CHROME_VERSION, SHIPPED } = await import(
  join(ROOT, "scripts", "build-chrome.mjs")
);

const firefox = JSON.parse(await readFile(join(ROOT, "manifest.json"), "utf8"));

test("chrome manifest drops Firefox-only keys", () => {
  const chrome = chromeManifest(firefox);
  assert.equal(chrome.browser_specific_settings, undefined);
  assert.equal(chrome.minimum_chrome_version, MIN_CHROME_VERSION);
});

test("chrome manifest differs from Firefox only where intended", () => {
  const chrome = chromeManifest(firefox);
  const stripped = structuredClone(firefox);
  delete stripped.browser_specific_settings;
  stripped.minimum_chrome_version = MIN_CHROME_VERSION;

  // Deep equality of everything else: any new Firefox-only key must be added
  // to chromeManifest() explicitly instead of leaking into the Chrome build.
  assert.deepEqual(chrome, stripped);
});

test("chrome manifest keeps the portable surface identical", () => {
  const chrome = chromeManifest(firefox);
  for (const key of [
    "manifest_version",
    "name",
    "version",
    "description",
    "icons",
    "permissions",
    "content_scripts",
    "action",
  ]) {
    assert.deepEqual(chrome[key], firefox[key], `${key} must not change`);
  }
  assert.equal(chrome.manifest_version, 3);
  assert.deepEqual(chrome.permissions, ["storage", "activeTab"]);
});

test("chrome manifest declares no Firefox background or sidebar", () => {
  const chrome = chromeManifest(firefox);
  assert.equal(chrome.background, undefined);
  assert.equal(chrome.sidebar_action, undefined);
});

test("shipped file list matches what web-ext packages", () => {
  assert.deepEqual(SHIPPED, ["icons", "src", "manifest.json"]);
});
