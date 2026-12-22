#!/usr/bin/env bash
# Wait for a job in this run attempt to finish and leave exactly one artifact.
# Polls because `needs` would hold the caller's own native build until the producer finished.
set -euo pipefail
PRODUCER="$1"
ARTIFACT="$2"
started=$(date +%s)
run="repos/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID"
missing=0
while true; do
  state="$(gh api "$run/attempts/$GITHUB_RUN_ATTEMPT/jobs?per_page=100" \
    --jq ".jobs[] | select(.name == \"$PRODUCER\" or (.name | endswith(\" / $PRODUCER\"))) | .conclusion // .status")" || {
    echo '::error::Could not read the producer job from the GitHub API.'
    exit 1
  }
  case "$state" in
    success) break ;;
    queued | in_progress | waiting | pending | requested) ;;
    '')
      missing=$((missing + 1))
      if [ "$missing" -ge 3 ]; then
        echo "::error::No producer job '$PRODUCER' in run attempt $GITHUB_RUN_ATTEMPT."
        exit 1
      fi
      ;;
    *)
      echo "::error::Producer job '$PRODUCER' ended as $state."
      exit 1
      ;;
  esac
  sleep 5
done
count="$(gh api "$run/artifacts?name=$ARTIFACT" --jq .total_count)" || {
  echo '::error::Could not list run artifacts from the GitHub API.'
  exit 1
}
if [ "$count" != 1 ]; then
  echo "::error::Producer succeeded without one '$ARTIFACT' artifact (found $count): unsupported ref, or not rebuilt in this attempt, so re-run all jobs."
  exit 1
fi
printf 'Waited for `%s`: %s s.\n\n' "$ARTIFACT" "$(($(date +%s) - started))" | tee -a "$GITHUB_STEP_SUMMARY"
