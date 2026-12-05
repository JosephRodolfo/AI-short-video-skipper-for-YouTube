"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const manifest = require(path.join(ROOT, "manifest.json"));

test("content scripts load in dependency order and exist", () => {
  const js = manifest.content_scripts[0].js;
  assert.deepEqual(js, [
    "src/core.js",
    "src/youtube.js",
    "src/widget.js",
    "src/content.js",
  ]);
  for (const file of js) {
    assert.equal(fs.existsSync(path.join(ROOT, file)), true, `${file} is missing`);
  }
});

test("host access stays limited to desktop YouTube", () => {
  assert.deepEqual(manifest.content_scripts[0].matches, [
    "*://www.youtube.com/*",
    "*://youtube.com/*",
  ]);
  assert.equal(manifest.manifest_version, 3);
});

test("add-on name keeps third-party trademarks out", () => {
  assert.equal(
    /youtube/i.test(manifest.name),
    false,
    "use the description for platform wording; store policy penalises a brand in the name"
  );
  assert.ok(manifest.name.trim().length > 0, "name must not be empty");
});

test("permissions and data collection declarations are unchanged", () => {
  assert.deepEqual(manifest.permissions, ["storage", "activeTab"]);
  const gecko = manifest.browser_specific_settings.gecko;
  assert.deepEqual(gecko.data_collection_permissions, { required: ["none"] });
  assert.equal(gecko.strict_min_version, "140.0");
});
