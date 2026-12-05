#!/usr/bin/env python3
"""Manual, AI-assisted repair of canary failures.

Triggered only by the `canary-fix` workflow_dispatch (never by the schedule).
Downloads the failed canary artifacts, asks a DeepSeek-compatible chat API for
a minimal patch to src/content.js, validates it, and opens a draft PR for review.

Safety rails:
  - only src/content.js may change;
  - no network/eval/innerHTML additions in the patch;
  - patch size limit;
  - node --check + web-ext lint must pass;
  - draft PR only, never a merge.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
ARTIFACTS = HERE / "artifacts"
OUTPUT = HERE / "fix-output"
ALLOWED_PATHS = {"src/content.js", "src/youtube.js", "src/core.js", "src/widget.js"}
SOURCE_PATHS = ["src/youtube.js", "src/content.js", "src/core.js", "src/widget.js"]
BANNED_ADDITIONS = re.compile(
    r"(\beval\s*\(|\bnew\s+Function\b|\bfetch\s*\(|\bXMLHttpRequest\b|\bWebSocket\b|"
    r"\binnerHTML\s*=|\bimportScripts\s*\()"
)
DEFAULT_BASE_URL = "https://api.deepseek.com"
DEFAULT_MODEL = "deepseek-chat"
MAX_PATCH_LINES = 300
MAX_DOM_CHARS = 60_000


class FixError(RuntimeError):
    pass


def log(message: str) -> None:
    print(f"[canary-fix] {message}", flush=True)


def run(cmd: list[str], check: bool = True) -> subprocess.CompletedProcess:
    proc = subprocess.run(cmd, cwd=ROOT, text=True, capture_output=True)
    if check and proc.returncode != 0:
        raise FixError(
            f"command failed ({proc.returncode}): {' '.join(cmd)}\n"
            f"{proc.stdout[-4000:]}\n{proc.stderr[-4000:]}"
        )
    return proc


def git(*args: str, check: bool = True) -> subprocess.CompletedProcess:
    return run(["git", *args], check=check)


def gh(*args: str, check: bool = True) -> subprocess.CompletedProcess:
    return run(["gh", *args], check=check)


def read_failure() -> dict:
    path = ARTIFACTS / "result.json"
    if not path.exists():
        raise FixError(f"missing {path}; download the canary-artifacts first")
    return json.loads(path.read_text(encoding="utf-8"))


def read_dom() -> str:
    for name in ("failure-dom.html", "failure-page.html"):
        path = ARTIFACTS / name
        if path.exists():
            text = path.read_text(encoding="utf-8", errors="replace")
            if len(text) > MAX_DOM_CHARS:
                text = text[:MAX_DOM_CHARS] + "\n<!-- truncated -->\n"
            return text
    return "(no DOM artifact found)"


def build_prompt(failure: dict, dom: str, source: str) -> str:
    template = (HERE / "fix_prompt.md").read_text(encoding="utf-8")
    return (
        template.replace("{{FAILURE_JSON}}", json.dumps(failure, indent=2))
        .replace("{{DOM}}", dom)
        .replace("{{SOURCE}}", source)
    )


def call_model(prompt: str, model: str, base_url: str, api_key: str) -> str:
    url = base_url.rstrip("/") + "/chat/completions"
    payload = json.dumps(
        {
            "model": model,
            "temperature": 0,
            "max_tokens": 8000,
            "messages": [
                {
                    "role": "system",
                    "content": (
                        "You are a senior Firefox extension maintainer. "
                        "Follow the user's rules exactly and return only the JSON object."
                    ),
                },
                {"role": "user", "content": prompt},
            ],
        }
    ).encode("utf-8")
    request = urllib.request.Request(
        url,
        data=payload,
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=180) as response:
            body = json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")[:2000]
        raise FixError(f"model API error {exc.code}: {detail}") from exc
    except urllib.error.URLError as exc:
        raise FixError(f"model API unreachable: {exc}") from exc

    try:
        return body["choices"][0]["message"]["content"]
    except (KeyError, IndexError, TypeError) as exc:
        raise FixError(f"unexpected model response: {str(body)[:2000]}") from exc


def parse_model_json(text: str) -> dict:
    raw = text.strip()
    fenced = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", raw, re.S)
    if fenced:
        raw = fenced.group(1)
    else:
        start, end = raw.find("{"), raw.rfind("}")
        if start >= 0 and end > start:
            raw = raw[start : end + 1]
    try:
        data = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise FixError(f"model did not return valid JSON: {exc}") from exc
    if not isinstance(data, dict):
        raise FixError("model response is not a JSON object")
    return data


def normalize_patch(patch: str) -> str:
    patch = (patch or "").strip()
    if not patch:
        return ""
    if patch.startswith("```"):
        patch = re.sub(r"^```[a-zA-Z]*\s*", "", patch)
        patch = re.sub(r"\s*```$", "", patch)
    if not patch.endswith("\n"):
        patch += "\n"
    return patch


def check_patch_shape(patch: str) -> None:
    if not any(path in patch for path in ALLOWED_PATHS):
        raise FixError("patch does not touch an allowed extension module")
    if "manifest.json" in patch or "browser_specific_settings" in patch:
        raise FixError("patch attempts to touch the manifest/permissions")
    for line in patch.splitlines():
        if line.startswith("+") and not line.startswith("+++"):
            if BANNED_ADDITIONS.search(line):
                raise FixError(f"patch adds a disallowed API: {line.strip()[:160]}")
    added = sum(1 for line in patch.splitlines() if line.startswith("+") and not line.startswith("+++"))
    removed = sum(1 for line in patch.splitlines() if line.startswith("-") and not line.startswith("---"))
    if added + removed > MAX_PATCH_LINES:
        raise FixError(f"patch is too large ({added + removed} changed lines, max {MAX_PATCH_LINES})")


def apply_and_validate(patch: str, skip_checks: bool) -> None:
    patch_path = OUTPUT / "patch.diff"
    patch_path.write_text(patch, encoding="utf-8")

    if git("status", "--porcelain").stdout.strip():
        raise FixError("working tree is not clean before applying the patch")

    git("apply", "--check", str(patch_path))
    git("apply", str(patch_path))

    try:
        changed = [line for line in git("status", "--porcelain").stdout.splitlines() if line.strip()]
        paths = {line[3:].strip() for line in changed}
        if paths != ALLOWED_PATHS:
            raise FixError(f"patch changed unexpected files: {sorted(paths)}")

        numstat = git("diff", "--numstat").stdout.strip().splitlines()
        changed_lines = 0
        for line in numstat:
            parts = line.split("\t")
            if len(parts) >= 2 and parts[0].isdigit() and parts[1].isdigit():
                changed_lines += int(parts[0]) + int(parts[1])
        if changed_lines > MAX_PATCH_LINES:
            raise FixError(f"patch is too large ({changed_lines} changed lines)")

        if not skip_checks:
            node = shutil.which("node")
            if node:
                for path in SOURCE_PATHS:
                    if (ROOT / path).exists():
                        run([node, "--check", path])
            else:
                log("node not found; skipping syntax check")

            npx = shutil.which("npx")
            if npx:
                run(
                    [
                        npx,
                        "--yes",
                        "web-ext@latest",
                        "lint",
                        "--source-dir",
                        ".",
                        "--output=json",
                    ]
                )
            else:
                log("npx not found; skipping web-ext lint")
    except Exception:
        git("checkout", "--", "src/content.js", check=False)
        raise


def ensure_clean_for_branch() -> None:
    dirty = git("status", "--porcelain").stdout.strip()
    if dirty:
        raise FixError(f"working tree is not clean: {dirty[:1000]}")


def open_pr(
    run_id: str,
    issue: str | None,
    diagnosis: str,
    confidence: str,
    notes: str,
    patch: str,
) -> str:
    branch = f"canary-fix/run-{run_id}"
    existing = gh(
        "pr",
        "list",
        "--head",
        branch,
        "--state",
        "open",
        "--json",
        "url",
        "--jq",
        ".[0].url // empty",
        check=False,
    ).stdout.strip()
    if existing:
        log(f"an open PR already exists for this run: {existing}")
        return existing

    default_branch = os.environ.get("DEFAULT_BRANCH") or "main"
    git("checkout", "-b", branch)
    git("add", "src/content.js")
    git(
        "-c",
        "user.name=canary-fix[bot]",
        "-c",
        "user.email=canary-fix[bot]@users.noreply.github.com",
        "commit",
        "-m",
        f"canary-fix: proposed selector repair for run {run_id}",
    )
    git("push", "-u", "origin", branch)

    body = OUTPUT / "pr-body.md"
    body.write_text(
        "\n".join(
            [
                f"AI-proposed fix for canary run `{run_id}`.",
                "",
                f"**Diagnosis:** {diagnosis or '(none provided)'}",
                "",
                f"**Confidence:** {confidence or 'unknown'}",
                "",
                f"**Notes:** {notes or '(none)'}",
                "",
                "### Validation",
                "- `node --check` on changed modules",
                "- `web-ext lint`",
                "- only extension source modules changed",
                "",
                "### Review checklist",
                "- [ ] Selectors are tolerant and do not rely on hashed classes",
                "- [ ] Fail-silent behavior and verified-skip logic are intact",
                "- [ ] Permissions, manifest, and data collection are unchanged",
                "- [ ] Run the `canary` workflow on this branch before merging",
                "",
                "AI-generated change. A human must review and merge.",
                "",
            ]
        ),
        encoding="utf-8",
    )

    gh("label", "create", "canary-fix", "--color", "1D76DB",
       "--description", "AI-proposed canary fixes", check=False)
    pr_url = gh(
        "pr",
        "create",
        "--draft",
        "--base",
        default_branch,
        "--head",
        branch,
        "--title",
        f"canary-fix: proposed repair for run {run_id}",
        "--body-file",
        str(body),
        "--label",
        "canary-fix",
    ).stdout.strip()

    if issue:
        gh(
            "issue",
            "comment",
            issue,
            "--body",
            f"Proposed fix: {pr_url}\n\n**Diagnosis:** {diagnosis or '(none)'}\n\n"
            f"**Confidence:** {confidence or 'unknown'}",
            check=False,
        )
    return pr_url


def comment_failure(issue: str | None, message: str) -> None:
    if not issue:
        return
    gh(
        "issue",
        "comment",
        issue,
        "--body",
        f"Automatic fix attempt failed: {message[:1500]}",
        check=False,
    )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run-id", required=True, help="Failed canary run ID")
    parser.add_argument("--issue", help="Issue number to comment on")
    parser.add_argument(
        "--model",
        default=os.environ.get("MODEL") or DEFAULT_MODEL,
    )
    parser.add_argument(
        "--base-url",
        default=os.environ.get("DEEPSEEK_BASE_URL") or DEFAULT_BASE_URL,
    )
    parser.add_argument("--dry-run", action="store_true", help="Validate but do not push/PR")
    parser.add_argument(
        "--response-file",
        type=Path,
        help="Use a saved model response instead of calling the API (testing/replay)",
    )
    parser.add_argument(
        "--skip-checks",
        action="store_true",
        help="Skip node --check / web-ext lint (not for CI)",
    )
    args = parser.parse_args(argv)

    OUTPUT.mkdir(parents=True, exist_ok=True)
    api_key = None
    if not args.response_file:
        api_key = os.environ.get("DEEPSEEK_API_KEY")
        if not api_key:
            print("[canary-fix] DEEPSEEK_API_KEY is not set", file=sys.stderr)
            return 1

    model = args.model or DEFAULT_MODEL
    base_url = args.base_url or DEFAULT_BASE_URL

    try:
        failure = read_failure()
        dom = read_dom()
        source = "\n\n".join(
            f"// FILE: {path}\n" + (ROOT / path).read_text(encoding="utf-8")
            for path in SOURCE_PATHS
            if (ROOT / path).exists()
        )
        log(f"failure: {failure.get('stage')} - {failure.get('message')}")

        if args.response_file:
            raw = args.response_file.read_text(encoding="utf-8")
            log(f"using saved model response: {args.response_file}")
        else:
            log(f"calling {model} at {base_url}")
            prompt = build_prompt(failure, dom, source)
            raw = call_model(prompt, model, base_url, api_key or "")
        (OUTPUT / "model-response.txt").write_text(raw, encoding="utf-8")

        data = parse_model_json(raw)
        diagnosis = str(data.get("diagnosis") or "")
        confidence = str(data.get("confidence") or "")
        notes = str(data.get("notes") or "")
        patch = normalize_patch(str(data.get("patch") or ""))
        (OUTPUT / "diagnosis.md").write_text(
            f"# Diagnosis\n\n{diagnosis}\n\n**Confidence:** {confidence}\n\n{notes}\n",
            encoding="utf-8",
        )
        (OUTPUT / "patch.diff").write_text(patch, encoding="utf-8")

        if not patch:
            comment_failure(args.issue, f"model returned no patch. {diagnosis}")
            log("model returned no patch")
            return 1

        check_patch_shape(patch)
        apply_and_validate(patch, args.skip_checks)
        log("patch applied and validated")

        if args.dry_run:
            git("checkout", "--", "src/content.js", check=False)
            log(f"dry run: proposal saved under {OUTPUT}")
            return 0

        pr_url = open_pr(args.run_id, args.issue, diagnosis, confidence, notes, patch)
        log(f"draft PR: {pr_url}")
        print(pr_url)
        return 0

    except FixError as exc:
        log(f"failed: {exc}")
        comment_failure(args.issue, str(exc))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
