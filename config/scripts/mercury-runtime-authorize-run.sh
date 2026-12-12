#!/bin/bash
# Proves this run may sign (assertTrustedRun) and that a reviewed signing request exists. For a push
# it asks GitHub how the pushed range relates to the previous head, so a force push, a new branch or
# any change besides the signing request fails closed.
set -euo pipefail

changed=$(mktemp)
trap 'rm -f -- "$changed"' EXIT
if [ "$GITHUB_EVENT_NAME" = push ]; then
  if ! [[ "${MERCURY_PUSH_BEFORE:-}" =~ ^[0-9a-f]{40}$ ]] || [ "$MERCURY_PUSH_BEFORE" = 0000000000000000000000000000000000000000 ]; then
    echo 'mercury-runtime: untrusted-run: signing push must fast-forward an existing branch' >&2
    exit 1
  fi
  compare=$(gh api "repos/$GITHUB_REPOSITORY/compare/$MERCURY_PUSH_BEFORE...$GITHUB_SHA")
  MERCURY_PUSH_COMPARE=$(jq -r .status <<<"$compare")
  export MERCURY_PUSH_COMPARE
  jq -r '.files[].filename' <<<"$compare" > "$changed"
fi
node config/scripts/mercury-runtime-release.mjs authorize-run "$changed"
