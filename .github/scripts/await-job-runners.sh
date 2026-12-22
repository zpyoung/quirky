#!/usr/bin/env bash
# Return once every named job in this run attempt has a runner, so a macOS job never holds one of
# five slots while its Linux bundles are still queued. Only delays the caller's dependents: on an
# API failure or timeout it returns anyway, and their own artifact wait reports a missing bundle.
set -uo pipefail
jobs="repos/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID/attempts/$GITHUB_RUN_ATTEMPT/jobs?per_page=100"
failures=0
# about 10 minutes: ubuntu-slim jobs are killed at 15, and every run shares one hourly API quota
for ((poll = 0; poll < 30; poll++)); do
  if states="$(gh api "$jobs" --jq '.jobs[] | select(.status == "in_progress" or .status == "completed") | .name')"; then
    queued=0
    for job in "$@"; do
      # a job in a called workflow is listed under its callers' names
      awk -v job="$job" '$0 == job || substr($0, length($0) - length(job) - 2) == " / " job { found = 1 }
        END { exit !found }' <<<"$states" || queued=$((queued + 1))
    done
    if [ "$queued" -eq 0 ]; then
      echo "Every bundle has a runner after $SECONDS s." | tee -a "$GITHUB_STEP_SUMMARY"
      exit 0
    fi
  elif [ "$((failures += 1))" -ge 3 ]; then
    echo '::warning::Could not read job states; starting macOS without waiting for the bundles.'
    exit 0
  fi
  sleep "$((poll < 12 ? 5 : 30))"
done
echo '::warning::Bundles are still queued after 10 minutes; starting macOS anyway.'
