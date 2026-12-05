#!/usr/bin/env bash
# Create or update the canary failure issue and send a push notification.
#
# The Firefox + Chrome matrix uploads one artifact per browser, so this script
# collects every result.json it can find and reports them in a single issue
# (one section per browser).
set -euo pipefail

run_url="${RUN_URL:-${GITHUB_SERVER_URL:-https://github.com}/${GITHUB_REPOSITORY:-}/actions/runs/${GITHUB_RUN_ID:-}}"

gh label create canary --color "B60205" --description "Scheduled canary failures" 2>/dev/null || true

existing=$(
  gh issue list --label canary --state open --json number,title \
    --jq '.[] | select(.title | startswith("Canary failure")) | .number' \
    2>/dev/null | head -n 1 || true
)

body=$(
  RUN_URL="$run_url" python3 - <<'PY'
import glob
import json
import os

run_url = os.environ.get("RUN_URL", "")
sections: list[str] = []

for path in sorted(glob.glob("canary/artifacts/**/result.json", recursive=True)):
    try:
        with open(path, encoding="utf-8") as handle:
            data = json.load(handle)
    except Exception:
        continue
    if data.get("ok"):
        continue

    label = os.path.basename(os.path.dirname(path)).replace("canary-artifacts-", "")
    if label in ("", "artifacts"):
        label = data.get("browser") or "canary"

    lines = [
        f"### {label}",
        "",
        f"- Stage: `{data.get('stage', 'unknown')}`",
        f"- Detail: {data.get('message', '')}",
        f"- Browser: `{data.get('browser') or 'firefox'} "
        f"{data.get('firefox') or 'unknown'}`",
        f"- Test video: `{data.get('videoId') or 'n/a'}`",
    ]

    links = data.get("links") or {}
    broken = links.get("broken") or []
    if broken:
        lines += ["", "**Dead links shipped in the extension**", ""]
        for item in broken:
            sources = ", ".join(item.get("sources") or [])
            lines.append(f"- {item.get('url')} — {item.get('detail')} (used in {sources})")
    blocked = links.get("blocked") or []
    if blocked:
        lines += ["", "Blocked (bot-protected, not treated as dead):", ""]
        for item in blocked:
            lines.append(f"- {item.get('url')} — {item.get('detail')}")

    sections.append("\n".join(lines))

if not sections:
    sections.append("No `result.json` was uploaded; check the run log for a harness failure.")

print("Canary failed.")
print()
print(f"- Run: {run_url}")
print("- Artifacts: uploaded to the failed run(s) (screenshot + DOM dump).")
print()
print("\n\n".join(sections))
PY
)

# Issues stay unassigned: assignment is what triggers an email, so the owner is
# only notified when ALERT_ASSIGNEE is set deliberately as a repository variable.
assignee="${ALERT_ASSIGNEE:-}"

create_issue() {
  gh issue create \
    --title "Canary failure: AI Label Detector" \
    --label canary \
    --body "$body" >/dev/null
}

if [ -n "${existing:-}" ]; then
  gh issue comment "$existing" --body "$body" >/dev/null
elif [ -n "$assignee" ]; then
  # An org owner cannot be assigned; fall back to an unassigned issue.
  gh issue create \
    --title "Canary failure: AI Label Detector" \
    --label canary \
    --body "$body" \
    --assignee "$assignee" >/dev/null || create_issue
else
  create_issue
fi

if [ -n "${NTFY_TOPIC:-}" ]; then
  stage=$(printf '%s' "$body" | sed -n 's/^- Stage: `\(.*\)`$/\1/p' | head -n 1)
  curl -fsS \
    -H "Title: AI Label Detector canary failed" \
    -H "Priority: high" \
    -H "Tags: warning" \
    -d "Stage: ${stage:-unknown}. ${run_url}" \
    "https://ntfy.sh/${NTFY_TOPIC}" >/dev/null || true
fi
