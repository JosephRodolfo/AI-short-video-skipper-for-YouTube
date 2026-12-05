// Prepare a Chrome Web Store build from the single Firefox manifest.
//
// Chrome (and therefore Edge/Opera) rejects or warns about Firefox-only keys:
//   - browser_specific_settings.gecko.id                       (AMO identity)
//   - browser_specific_settings.gecko.data_collection_permissions
//   - browser_specific_settings.gecko.strict_min_version
// Everything else is portable, so the transform below is the whole difference.
//
// Usage:
//   node scripts/build-chrome.mjs
//   npx --yes web-ext@latest build --no-config-discovery \
//     --source-dir build/chrome --artifacts-dir dist \
//     --filename ai_label_detector_for_youtube-<version>-chrome.zip

import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(HERE, "..");
export const OUT_DIR = join(ROOT, "build", "chrome");

// The exact set `web-ext build` ships for Firefox (see web-ext-config.mjs).
export const SHIPPED = ["icons", "src", "manifest.json"];

// Chrome 116 covers promise-returning chrome.storage / chrome.tabs used here.
export const MIN_CHROME_VERSION = "116";

/**
 * Strip Firefox-only manifest keys and add the Chrome equivalent.
 * Exported so a test can prove the two manifests never drift.
 */
export function chromeManifest(firefoxManifest) {
  const manifest = structuredClone(firefoxManifest);

  delete manifest.browser_specific_settings;
  delete manifest.applications;
  delete manifest.sidebar_action;

  // This extension is content-script + popup only, so `action`, `permissions`
  // and `content_scripts` need no translation.
  manifest.minimum_chrome_version = MIN_CHROME_VERSION;

  return manifest;
}

export async function buildChrome({ root = ROOT, outDir = OUT_DIR } = {}) {
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });

  const source = JSON.parse(await readFile(join(root, "manifest.json"), "utf8"));
  const manifest = chromeManifest(source);

  for (const entry of SHIPPED) {
    if (entry === "manifest.json") continue;
    await cp(join(root, entry), join(outDir, entry), { recursive: true });
  }
  await writeFile(
    join(outDir, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8"
  );

  return { outDir, manifest };
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  const { outDir, manifest } = await buildChrome();
  console.log(
    `[chrome] prepared ${outDir} (v${manifest.version}, ` +
      `min Chrome ${manifest.minimum_chrome_version})`
  );
}
