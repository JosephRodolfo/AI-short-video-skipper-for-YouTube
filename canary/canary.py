#!/usr/bin/env python3
"""Scheduled live canary for the AI Label Skipper extension.

The workflow builds the extension, installs it into a real Firefox, opens a
curated Short that YouTube labels "Made with AI", and checks that the extension
actually advances the feed and shows the watch-page banner.

Exit codes:
  0  healthy
  1  extension or harness failure
  2  no curated test video shows the label any more (test data is stale)
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from datetime import datetime, timezone
from pathlib import Path

from selenium import webdriver
from selenium.webdriver.firefox.options import Options
from selenium.webdriver.firefox.service import Service

HERE = Path(__file__).resolve().parent
ARTIFACTS = HERE / "artifacts"
VIDEOS_FILE = HERE / "videos.json"

SHORTS_CONTAINER = "#shorts-container"

# External URLs are scraped out of the packaged extension, so a link that ships
# dead (a moved help page, a typo) is caught by the same scheduled run.
LINK_RE = re.compile(r"https?://[^\s\"'<>)]+")
LINK_UA = (
    "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0"
)
# Namespaces and XML schemas are documentation, not clickable links.
LINK_HOSTS_IGNORED = ("w3.org",)

# True when a visible AI-label candidate exists inside the Shorts viewport.
# Independent of the extension's own selectors: aria-label, the disclosure link,
# or the visible "Made with AI" / "AI" text.
VISIBLE_LABEL_JS = """
const c = document.querySelector('#shorts-container');
if (!c) return false;
const cr = c.getBoundingClientRect();
const isLabel = (el) => {
  const a = el.getAttribute('aria-label') || '';
  const h = el.getAttribute('href') || '';
  const t = (el.textContent || '').trim();
  if (/(made with ai|altered or synthetic|synthetic content)/i.test(a)) return true;
  if (h.includes('youtube/answer/15447836')) return true;
  if (/^made with ai$/i.test(t)) return true;
  if (/^ai$/i.test(t) && el.closest('button, [role="button"]')) return true;
  return false;
};
const candidates = [
  ...c.querySelectorAll('[aria-label], a[href]'),
  ...c.querySelectorAll('span, div'),
];
return candidates.some((el) => {
  if (!isLabel(el)) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && r.top >= cr.top - 8 && r.bottom <= cr.bottom + 8;
});
"""

SNAPSHOT_JS = """
const c = document.querySelector('#shorts-container');
const sr = document.getElementById('ytai-detector-host')?.shadowRoot;
const toast = sr && sr.querySelector('.ytai-toast');
const m = location.pathname.match(/^\\/shorts\\/([^/?#]+)/);
return {
  scrollTop: c ? c.scrollTop : -1,
  url: location.href,
  shortId: m ? m[1] : null,
  toast: !!(toast && !toast.hidden),
  host: !!sr
};
"""

# YouTube snaps the feed to the first reel shortly after load. Wait until the
# scroll position holds still so that snap is not read as the extension acting.
SETTLE_JS = """
const done = arguments[arguments.length - 1];
const limit = arguments[0] || 3000;
const c = document.querySelector('#shorts-container');
if (!c) { done(false); return; }
const start = Date.now();
let last = c.scrollTop;
let stableSince = start;
const tick = () => {
  const now = Date.now();
  if (c.scrollTop !== last) { last = c.scrollTop; stableSince = now; }
  if (now - stableSince > 400 || now - start > limit) { done(true); return; }
  setTimeout(tick, 100);
};
tick();
"""

# A cold YouTube session sometimes keeps only the first reel mounted and leaves
# the container unscrollable, so *no one* could advance the feed. Distinguish
# that from the extension failing to act.
FEED_STATE_JS = """
const c = document.querySelector('#shorts-container');
if (!c) return { scrollable: false, reels: 0, room: 0, top: 0 };
const reels = c.querySelectorAll('.reel-video-in-sequence-new').length;
const room = c.scrollHeight - c.clientHeight;
return {
  scrollable: room >= Math.max(120, c.clientHeight * 0.5),
  reels,
  room,
  top: c.scrollTop,
};
"""

# Fixture preflight: with no extension installed, prove that *anything* could
# advance this feed. If this fails the environment is wrong, not the extension.
PREFLIGHT_SCROLL_JS = """
const done = arguments[arguments.length - 1];
const c = document.querySelector('#shorts-container');
if (!c) { done({ error: 'no-container' }); return; }
const reels = [...c.querySelectorAll('.reel-video-in-sequence-new')];
const start = c.scrollTop;
const next = reels[1] ? reels[1].offsetTop : start + c.clientHeight;
try { c.scrollTo({ top: next, behavior: 'auto' }); } catch (e) { c.scrollTop = next; }
setTimeout(() => done({
  start,
  target: next,
  after: c.scrollTop,
  moved: Math.abs(c.scrollTop - start) > 20,
  reels: reels.length,
}), 400);
"""

WATCH_LABEL_JS = """
const scope = document.querySelector('ytd-watch-metadata') || document.body;
if (!scope) return false;
return [...scope.querySelectorAll('[aria-label], a[href]')].some((el) => {
  const a = el.getAttribute('aria-label') || '';
  const h = el.getAttribute('href') || '';
  return /(made with ai|altered or synthetic|synthetic content)/i.test(a) ||
         h.includes('youtube/answer/15447836');
});
"""

BANNER_JS = """
const sr = document.getElementById('ytai-detector-host')?.shadowRoot;
if (!sr) return false;
const b = sr.querySelector('.ytai-banner');
return !!(b && !b.hidden);
"""


class Failure(Exception):
    def __init__(self, stage: str, message: str, exit_code: int = 1):
        super().__init__(message)
        self.stage = stage
        self.message = message
        self.exit_code = exit_code


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def build_firefox(headless: bool, extension: Path | None) -> webdriver.Firefox:
    options = Options()
    binary = os.environ.get("FIREFOX_PATH")
    if binary:
        options.binary_location = binary
    if headless:
        options.add_argument("-headless")

    prefs = {
        "intl.accept_languages": "en-US, en",
        "browser.shell.checkDefaultBrowser": False,
        "datareporting.policy.dataSubmissionEnabled": False,
        "toolkit.telemetry.enabled": False,
        "media.autoplay.default": 0,
        "media.autoplay.blocking_policy": 0,
    }
    for key, value in prefs.items():
        options.set_preference(key, value)

    gecko = os.environ.get("GECKODRIVER") or None
    if gecko and not os.path.exists(gecko):
        gecko = shutil.which(gecko) or None
    service = Service(executable_path=gecko) if gecko else Service()
    driver = webdriver.Firefox(options=options, service=service)

    if extension:
        install_extension(driver, extension)

    return driver


def install_extension(driver, extension: Path) -> None:
    if hasattr(driver, "install_web_extension"):
        try:
            driver.install_web_extension(str(extension), permanent=False)
        except Exception:
            driver.install_addon(str(extension), temporary=True)
    else:  # older Selenium
        driver.install_addon(str(extension), temporary=True)


def quit_driver(driver) -> None:
    try:
        driver.quit()
    except Exception:
        pass


def build_chrome(headless: bool, extension: Path | None) -> webdriver.Chrome:
    from selenium.webdriver.chrome.options import Options as ChromeOptions
    from selenium.webdriver.chrome.service import Service as ChromeService

    options = ChromeOptions()
    binary = os.environ.get("CHROME_PATH")
    if binary:
        options.binary_location = binary
    if headless:
        options.add_argument("--headless=new")

    for arg in (
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-search-engine-choice-screen",
        "--disable-features=Translate,MediaRouter",
        "--disable-dev-shm-usage",
        "--lang=en-US",
    ):
        options.add_argument(arg)
    if headless:
        options.add_argument("--disable-gpu")
    if os.environ.get("CI") or os.environ.get("CHROME_NO_SANDBOX"):
        options.add_argument("--no-sandbox")

    if extension:
        # Chrome loads an unpacked directory, never the packaged zip.
        options.add_argument(f"--disable-extensions-except={extension}")
        options.add_argument(f"--load-extension={extension}")

    chrome_driver = os.environ.get("CHROMEDRIVER") or None
    if chrome_driver and not os.path.exists(chrome_driver):
        chrome_driver = shutil.which(chrome_driver) or None
    service = ChromeService(executable_path=chrome_driver) if chrome_driver else ChromeService()
    return webdriver.Chrome(options=options, service=service)


def build_driver(browser: str, headless: bool, extension: Path | None = None):
    if browser == "chrome":
        return build_chrome(headless, extension)
    return build_firefox(headless, extension)


def wait_js(driver, script: str, timeout: float, args=(), poll: float = 0.25):
    deadline = time.time() + timeout
    last = None
    while time.time() < deadline:
        try:
            last = driver.execute_script(script, *args)
            if last:
                return last
        except Exception:
            last = None
        time.sleep(poll)
    return last


def load_videos() -> list[dict]:
    data = json.loads(VIDEOS_FILE.read_text(encoding="utf-8"))
    videos = data.get("videos", []) if isinstance(data, dict) else data
    return [v for v in videos if isinstance(v, dict) and v.get("id")]


def extract_links(zip_path: Path) -> list[dict]:
    """Collect the external links that actually ship in the built extension."""
    found: dict[str, set[str]] = {}
    try:
        with zipfile.ZipFile(zip_path) as archive:
            for name in archive.namelist():
                if not name.endswith((".js", ".html")):
                    continue
                try:
                    text = archive.read(name).decode("utf-8", "replace")
                except Exception:
                    continue
                for raw in LINK_RE.findall(text):
                    url = raw.rstrip(".,;:)'\"")
                    host = urllib.parse.urlsplit(url).hostname or ""
                    if not host or host.endswith(LINK_HOSTS_IGNORED):
                        continue
                    found.setdefault(url, set()).add(name)
    except Exception as exc:  # noqa: BLE001 - a scan failure must not hide the rest
        print(f"[canary] could not scan {zip_path}: {exc}", flush=True)
        return []
    return [
        {"url": url, "sources": sorted(sources)}
        for url, sources in sorted(found.items())
    ]


def check_link(url: str, timeout: float = 10.0) -> tuple[str, str]:
    """Return (state, detail); state is 'ok', 'broken' or 'blocked'."""
    request = urllib.request.Request(
        url,
        headers={"User-Agent": LINK_UA, "Accept": "text/html,application/xhtml+xml"},
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return "ok", f"HTTP {response.status}"
    except urllib.error.HTTPError as exc:
        if exc.code in (404, 410):
            return "broken", f"HTTP {exc.code}"
        if exc.code in (401, 403, 429):
            # Bot protection; not proof that the page moved.
            return "blocked", f"HTTP {exc.code} (bot protection?)"
        return "broken", f"HTTP {exc.code}"
    except Exception as exc:  # noqa: BLE001 - DNS/TLS/timeouts all count as broken
        return "broken", f"{type(exc).__name__}: {exc}"


def check_links(links: list[dict], timeout: float = 10.0, attempts: int = 2) -> dict:
    report: dict = {"checked": len(links), "ok": [], "broken": [], "blocked": []}
    for link in links:
        state, detail = "broken", "not checked"
        for attempt in range(attempts):
            state, detail = check_link(link["url"], timeout)
            if state != "broken" or attempt == attempts - 1:
                break
            time.sleep(1.5)
        bucket = state if state in ("ok", "blocked") else "broken"
        report[bucket].append(
            {"url": link["url"], "sources": link["sources"], "detail": detail}
        )
    return report


def dump_artifacts(driver) -> None:
    ARTIFACTS.mkdir(parents=True, exist_ok=True)
    try:
        driver.save_screenshot(str(ARTIFACTS / "failure.png"))
    except Exception:
        pass
    try:
        html = driver.page_source or ""
        (ARTIFACTS / "failure-page.html").write_text(html[:2_000_000], encoding="utf-8")
    except Exception:
        pass
    try:
        dom = driver.execute_script(
            """
            const c = document.querySelector('#shorts-container');
            const w = document.querySelector('ytd-watch-metadata');
            return (c ? c.outerHTML : '') + '\\n\\n<!-- watch metadata -->\\n' + (w ? w.outerHTML : '');
            """
        )
        (ARTIFACTS / "failure-dom.html").write_text((dom or "")[:500_000], encoding="utf-8")
    except Exception:
        pass


def write_summary(result: dict) -> None:
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    if not path:
        return
    icon = "✅" if result.get("ok") else "❌"
    lines = [
        f"## Canary {icon}",
        "",
        f"- Result: **{'pass' if result.get('ok') else 'fail'}**",
        f"- Browser: `{result.get('browser') or 'firefox'} "
        f"{result.get('firefox') or 'unknown'}`",
        f"- Test video: `{result.get('videoId') or 'n/a'}`",
    ]
    if result.get("stage"):
        lines.append(f"- Stage: `{result['stage']}`")
    if result.get("message"):
        lines.append(f"- Detail: {result['message']}")
    if result.get("watch"):
        lines.append(f"- Watch page: {result['watch']}")
    fixture = result.get("fixture") or {}
    if fixture:
        lines.append(
            f"- Fixture (no extension): `{fixture.get('videoId')}` "
            f"reels={fixture.get('reels')} room={fixture.get('room')}px"
        )
    links = result.get("links") or {}
    if links:
        broken = links.get("broken") or []
        blocked = links.get("blocked") or []
        lines.append(
            f"- Links: {len(links.get('ok') or [])} ok, {len(broken)} dead, "
            f"{len(blocked)} blocked"
        )
        for item in broken:
            lines.append(f"  - DEAD `{item['url']}` — {item['detail']}")
    try:
        Path(path).write_text("\n".join(lines) + "\n", encoding="utf-8")
    except Exception:
        pass


def write_result(result: dict) -> None:
    (ARTIFACTS / "result.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
    write_summary(result)


def preflight(driver, videos: list[dict], timeout: float) -> dict:
    """Validate the fixture with the extension absent.

    Answers "is this Short a usable test rig right now?" before the extension is
    allowed to influence the page: right video, label visible, at least two reels
    mounted, and a container that actually scrolls for a plain script.
    """
    reasons: list[str] = []
    for video in videos:
        vid = video["id"]
        print(f"[canary] preflight {vid}", flush=True)
        driver.get(f"https://www.youtube.com/shorts/{vid}?hl=en&gl=US")
        if not wait_js(driver, f"return !!document.querySelector('{SHORTS_CONTAINER}')", timeout):
            reasons.append(f"{vid}: no #shorts-container")
            continue

        driver.execute_async_script(SETTLE_JS, 4000)

        if f"/shorts/{vid}" not in (driver.current_url or ""):
            reasons.append(f"{vid}: redirected to {driver.current_url}")
            continue

        if not wait_js(driver, VISIBLE_LABEL_JS, timeout):
            reasons.append(f"{vid}: no visible AI label")
            continue

        state = driver.execute_script(FEED_STATE_JS)
        if not state["scrollable"] or state["reels"] < 2:
            reasons.append(
                f"{vid}: feed not advanceable "
                f"(reels={state['reels']}, room={state['room']}px)"
            )
            continue

        scroll = driver.execute_async_script(PREFLIGHT_SCROLL_JS)
        if not scroll.get("moved"):
            reasons.append(f"{vid}: container did not scroll ({scroll})")
            continue

        print(
            f"[canary] preflight ok for {vid} "
            f"(reels={state['reels']}, moved to {scroll['after']:.0f}px)",
            flush=True,
        )
        return {
            "videoId": vid,
            "reels": state["reels"],
            "room": state["room"],
            "scrolledTo": scroll["after"],
        }

    raise Failure(
        "fixture",
        "No curated video is a usable test rig right now: " + "; ".join(reasons[:3]),
        exit_code=2,
    )


def run(
    zip_path: Path | None,
    timeout: float,
    headless: bool,
    skip_links: bool = False,
    browser: str = "firefox",
    extension_dir: Path | None = None,
    use_preflight: bool = False,
) -> tuple[dict, int]:
    ARTIFACTS.mkdir(parents=True, exist_ok=True)
    result: dict = {
        "ok": False,
        "when": now(),
        "browser": browser,
        "firefox": None,
        "videoId": None,
    }
    videos = load_videos()
    if not videos:
        raise Failure("test-data", "canary/videos.json has no usable entries", exit_code=2)

    # Cheap, browser-free check so a dead help link is reported alongside any
    # other failure (and on its own when everything else passes).
    if not skip_links and zip_path:
        result["links"] = check_links(extract_links(zip_path))
        print(
            f"[canary] links: {len(result['links']['ok'])} ok, "
            f"{len(result['links']['broken'])} dead, "
            f"{len(result['links']['blocked'])} blocked",
            flush=True,
        )

    # Fixture check first, in a browser with no extension loaded, so a bad rig
    # can never be reported as a broken extension. A cold session sometimes gets
    # a degraded Shorts page, so one retry keeps that from becoming an alert.
    probe = None
    driver = None
    fixture_attempts = 2 if use_preflight else 0

    for attempt in range(fixture_attempts):
        probe = build_driver(browser, headless)
        try:
            result["firefox"] = probe.capabilities.get("browserVersion")
            result["fixture"] = preflight(probe, videos, timeout)
        except Failure as exc:
            retry = exc.stage == "fixture" and attempt + 1 < fixture_attempts
            if retry:
                print(
                    f"[canary] fixture attempt {attempt + 1} failed "
                    f"({exc.message}); retrying in a fresh browser",
                    flush=True,
                )
                quit_driver(probe)
                probe = None
                continue
            result.update({"ok": False, "stage": exc.stage, "message": exc.message})
            dump_artifacts(probe)
            write_result(result)
            quit_driver(probe)
            return result, exc.exit_code
        except Exception as exc:  # noqa: BLE001
            result.update(
                {"ok": False, "stage": "harness", "message": f"{type(exc).__name__}: {exc}"}
            )
            dump_artifacts(probe)
            write_result(result)
            quit_driver(probe)
            return result, 1
        else:
            break

    if probe is not None:
        validated = result["fixture"]["videoId"]
        videos = [v for v in videos if v["id"] == validated] + [
            v for v in videos if v["id"] != validated
        ]

        # Firefox can install the add-on at runtime, so keep the exact session the
        # preflight approved: a second load can land in a degraded page state
        # (single reel, unscrollable) and look like an extension failure.
        if browser == "firefox":
            try:
                install_extension(probe, zip_path)
            except Exception:
                quit_driver(probe)
            else:
                driver = probe

    # Firefox installs the built zip; Chrome loads the unpacked directory the
    # build script prepared. Passing the wrong one silently runs the canary
    # without the extension, which looks exactly like a broken extension.
    if driver is None:
        extension = extension_dir if browser == "chrome" else zip_path
        driver = build_driver(browser, headless, extension)
    try:
        result["firefox"] = driver.capabilities.get("browserVersion")
        driver.set_window_size(1280, 900)

        # Best-effort consent/region stabilization, then each curated video.
        driver.get("https://www.youtube.com/?hl=en&gl=US")
        for name, value in (("CONSENT", "YES+1"), ("SOCS", "CAI")):
            try:
                driver.add_cookie({"name": name, "value": value, "domain": ".youtube.com"})
            except Exception:
                pass

        short_id = None
        stale_reasons: list[str] = []
        unscrollable: list[str] = []
        for video in videos:
            vid = video["id"]
            print(f"[canary] trying {vid}", flush=True)
            driver.get(f"https://www.youtube.com/shorts/{vid}?hl=en&gl=US")
            if not wait_js(driver, f"return !!document.querySelector('{SHORTS_CONTAINER}')", timeout):
                stale_reasons.append(f"{vid}: no #shorts-container")
                continue

            # Let the initial snap settle, then watch for either the label or the
            # extension acting on it. The video id in the URL, not the scroll
            # position, is the anchor: the extension can skip before any baseline
            # can be captured, and the next reel may carry an AI label of its own
            # (which used to be misreported as "label present, feed unchanged").
            driver.execute_async_script(SETTLE_JS, 4000)
            baseline = driver.execute_script(SNAPSHOT_JS)
            deadline = time.time() + timeout
            saw_label = False
            effect = False
            while time.time() < deadline:
                snap = driver.execute_script(SNAPSHOT_JS)
                if snap["shortId"] and snap["shortId"] != vid:
                    effect = True
                    break
                if snap["toast"] or abs(snap["scrollTop"] - baseline["scrollTop"]) > 50:
                    effect = True
                    break
                if driver.execute_script(VISIBLE_LABEL_JS):
                    saw_label = True
                time.sleep(0.5)

            if effect:
                short_id = vid
                result["videoId"] = vid
                print(f"[canary] skip worked for {vid}", flush=True)
                break
            if saw_label:
                state = driver.execute_script(FEED_STATE_JS)
                if not state["scrollable"]:
                    print(
                        f"[canary] {vid}: feed not scrollable in this session "
                        f"(reels={state['reels']}, room={state['room']}px); "
                        "not blaming the extension",
                        flush=True,
                    )
                    unscrollable.append(vid)
                    continue
                raise Failure(
                    "shorts-skip",
                    f"AI label was present but the feed did not advance for {vid}",
                )
            stale_reasons.append(f"{vid}: no visible AI label within {timeout:.0f}s")

        if not short_id:
            if unscrollable:
                raise Failure(
                    "feed-not-scrollable",
                    "The Shorts feed stayed unscrollable (only one reel mounted, no "
                    "scroll room) and no curated video could be tested; this is the "
                    f"page, not the extension ({', '.join(unscrollable)})",
                    exit_code=2,
                )
            raise Failure(
                "test-data",
                "No curated video shows the AI label any more; update canary/videos.json "
                f"({'; '.join(stale_reasons[:3])})",
                exit_code=2,
            )

        # Watch page: the warning banner must appear.
        driver.get(f"https://www.youtube.com/watch?v={short_id}&hl=en&gl=US")
        wait_js(driver, "return !!document.querySelector('ytd-watch-metadata')", min(timeout, 15))
        if wait_js(driver, BANNER_JS, timeout):
            result["watch"] = "banner shown"
        elif driver.execute_script(WATCH_LABEL_JS):
            raise Failure(
                "watch-banner",
                "Watch page has the AI label but the warning banner did not appear",
            )
        else:
            result["watch"] = "skipped: watch page did not expose the label"

        broken = (result.get("links") or {}).get("broken") or []
        if broken:
            listing = "; ".join(f"{b['url']} ({b['detail']})" for b in broken[:5])
            raise Failure("links", f"Extension links are dead: {listing}")

        result["ok"] = True
        return result, 0

    except Failure as exc:
        result.update({"ok": False, "stage": exc.stage, "message": exc.message})
        dump_artifacts(driver)
        return result, exc.exit_code
    except Exception as exc:  # noqa: BLE001 - report harness failures too
        result.update(
            {"ok": False, "stage": "harness", "message": f"{type(exc).__name__}: {exc}"}
        )
        dump_artifacts(driver)
        return result, 1
    finally:
        try:
            driver.quit()
        except Exception:
            pass
        write_result(result)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "zip",
        type=Path,
        nargs="?",
        help="Path to the built extension zip (Firefox)",
    )
    parser.add_argument("--timeout", type=float, default=40.0, help="Seconds to wait per check")
    parser.add_argument("--headless", action="store_true", help="Run the browser headless")
    parser.add_argument(
        "--browser",
        choices=("firefox", "chrome"),
        default="firefox",
        help="Browser to drive (Chrome loads --extension-dir instead of a zip)",
    )
    parser.add_argument(
        "--extension-dir",
        type=Path,
        help="Unpacked extension directory (required for --browser chrome)",
    )
    parser.add_argument(
        "--skip-links",
        action="store_true",
        help="Do not probe the external links shipped in the extension",
    )
    parser.add_argument(
        "--preflight",
        action="store_true",
        help="Validate the fixture in a browser without the extension first",
    )
    args = parser.parse_args(argv)

    extension_dir = args.extension_dir.resolve() if args.extension_dir else None
    zip_path = args.zip.resolve() if args.zip else None

    if args.browser == "chrome":
        if not extension_dir or not (extension_dir / "manifest.json").exists():
            print(
                "[canary] --extension-dir with a manifest.json is required for Chrome "
                "(run: node scripts/build-chrome.mjs)",
                file=sys.stderr,
            )
            return 1
    elif not zip_path or not zip_path.exists():
        print("[canary] extension zip not found (pass the built .zip path)", file=sys.stderr)
        return 1

    result, code = run(
        zip_path,
        args.timeout,
        args.headless,
        args.skip_links,
        args.browser,
        extension_dir,
        args.preflight,
    )
    print(json.dumps(result, indent=2), flush=True)
    return code


if __name__ == "__main__":
    raise SystemExit(main())
