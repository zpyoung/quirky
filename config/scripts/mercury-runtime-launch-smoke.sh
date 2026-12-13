#!/bin/bash
# Launches the gateway's two side-effect-free probes with an empty environment and checks them
# against the bundle: --licenses must print RELIQUARY-NOTICE, and --build-info's authorization must
# match the runtimeAuthorization the build record declares.
set -euo pipefail

binary=${1:?usage: mercury-runtime-launch-smoke.sh <binary> <notice> <build-record>}
notice=${2:?notice file required}
record=${3:?build record required}
home=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/mercury-launch.XXXXXX")
trap 'rm -rf -- "$home"' EXIT

probe() {
  (cd "$home" && env -i HOME="$home" PATH=/usr/bin:/bin "$binary" "$@")
}

if ! cmp -s <(probe --licenses) <(cat "$notice"; printf '\n'); then
  echo 'mercury-runtime: launch-mismatch: --licenses does not print RELIQUARY-NOTICE' >&2
  exit 1
fi
reported=$(probe --build-info |
  jq -cS '.authorization | {contract, required, supportedVersions: .supported_versions, methods}')
declared=$(jq -cS '.runtimeAuthorization' "$record")
if [ "$reported" != "$declared" ]; then
  echo "mercury-runtime: launch-mismatch: --build-info reports $reported, build record declares $declared" >&2
  exit 1
fi
echo "launch smoke passed: runtimeAuthorization $reported"
