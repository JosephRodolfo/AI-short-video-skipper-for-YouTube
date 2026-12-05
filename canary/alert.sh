#!/usr/bin/env bash
# Create or update the canary failure issue and send a push notification.
set -euo pipefail

run_url="${GITHUB_SERVER_URL:-https://github.com}/${GITHUB_REPOSITORY:-}/actions/runs/${GITHUB_RUN_ID:-}"
stage="unknown"
message="See the failed run and its artifacts."

if [ -f canary/artifacts/result.json ]; then
  stage=$(python3 -c "import json;print(json.load(open('canary/artifacts/result.json')).get('stage','unknown'))" 2>/dev/null || echo unknown)
  message=$(python3 -c "import json;print(json.load(open('canary/artifacts/result.json')).get('message',''))" 2>/dev/null || true)
fi

gh label create canary --color "B60205" --description "Scheduled canary failures" 2>/dev/null || true

existing=$(
  gh issue list --label canary --state open --json number,title \
    --jq '.[] | select(.title | startswith("Canary failure")) | .number' \
    2>/dev/null | head -n 1 || true
)

body=$(printf 'Canary failed.\n\n- Stage: `%s`\n- Detail: %s\n- Run: %s\n- Artifacts: uploaded to the failed run (screenshot + DOM dump).\n' \
  "$stage" "$message" "$run_url")

# Link rot is reported as an extra section so one issue covers both a broken
# selector and a dead help URL.
links_section=""
if [ -f canary/artifacts/result.json ]; then
  links_section=$(
    python3 - <<'PY' 2>/dev/null || true
import json

try:
    data = json.load(open("canary/artifacts/result.json"))
except Exception:
    raise SystemExit(0)

links = data.get("links") or {}
broken = links.get("broken") or []
blocked = links.get("blocked") or []
if not broken:
    raise SystemExit(0)

print("\n**Dead links shipped in the extension**\n")
for item in broken:
    sources = ", ".join(item.get("sources") or [])
    print(f"- {item.get('url')} — {item.get('detail')} (used in {sources})")
if blocked:
    print("\nBlocked (checked but bot-protected, not treated as dead):\n")
    for item in blocked:
        print(f"- {item.get('url')} — {item.get('detail')}")
PY
  )
fi

if [ -n "$links_section" ]; then
  body=$(printf '%s\n%s\n' "$body" "$links_section")
fi

# Assign the issue so GitHub notifies the owner even without watching the repo.
assignee="${ALERT_ASSIGNEE:-${GITHUB_REPOSITORY_OWNER:-}}"

if [ -n "${existing:-}" ]; then
  gh issue comment "$existing" --body "$body" >/dev/null
else
  create_issue() {
    gh issue create \
      --title "Canary failure: AI Label Detector" \
      --label canary \
      --body "$body" >/dev/null
  }

  if [ -n "$assignee" ]; then
    # An org owner cannot be assigned; fall back to an unassigned issue.
    gh issue create \
      --title "Canary failure: AI Label Detector" \
      --label canary \
      --body "$body" \
      --assignee "$assignee" >/dev/null || create_issue
  else
    create_issue
  fi
fi

if [ -n "${NTFY_TOPIC:-}" ]; then
  curl -fsS \
    -H "Title: AI Label Detector canary failed" \
    -H "Priority: high" \
    -H "Tags: warning" \
    -d "Stage: ${stage}. ${run_url}" \
    "https://ntfy.sh/${NTFY_TOPIC}" >/dev/null || true
fi
