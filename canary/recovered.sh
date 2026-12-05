#!/usr/bin/env bash
# Comment on and close the open canary failure issue after a successful run.
set -euo pipefail

run_url="${GITHUB_SERVER_URL:-https://github.com}/${GITHUB_REPOSITORY:-}/actions/runs/${GITHUB_RUN_ID:-}"

existing=$(
  gh issue list --label canary --state open --json number,title \
    --jq '.[] | select(.title | startswith("Canary failure")) | .number' \
    2>/dev/null | head -n 1 || true
)

if [ -n "${existing:-}" ]; then
  gh issue comment "$existing" --body "Recovered in ${run_url}." >/dev/null
  gh issue close "$existing" >/dev/null
fi
