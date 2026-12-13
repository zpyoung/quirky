#!/usr/bin/env bash
# Fetches the pinned, qualified (unsigned) Mercury gateway for CI-only real-owner tests and
# refuses it unless the archive, its detached manifest and the unpacked binary all match the pin.
# Usage: fetch-qualified-gateway.sh <out-dir>   (needs GH_TOKEN; prints the binary path last)
set -euo pipefail

out="${1:?usage: fetch-qualified-gateway.sh <out-dir>}"
pin="$(cd "$(dirname "$0")" && pwd)/qualified-unsigned-gateway.json"
field() { node -e 'const p=require(process.argv[1]);console.log(process.argv[2].split(".").reduce((o,k)=>o[k],p))' "$pin" "$1"; }

repository="$(field repository)"
run_id="$(field runId)"
artifact="$(field artifact)"
archive="$(field archive.name)"
binary="$(field binary.name)"

download="$out/download"
unpacked="$out/unpacked"
rm -rf "$download" "$unpacked"
mkdir -p "$download" "$unpacked"
gh run download "$run_id" -R "$repository" -n "$artifact" -D "$download"

expect() {
  local path="$1" want="$2" got
  got="$(shasum -a 256 "$path" | cut -d' ' -f1)"
  if [ "$got" != "$want" ]; then
    echo "::error::$(basename "$path") sha256 $got does not match the pin $want" >&2
    exit 1
  fi
}
expect "$download/$archive" "$(field archive.sha256)"
expect "$download/$archive.manifest.json" "$(field manifestSha256)"
tar -xzf "$download/$archive" -C "$unpacked"
expect "$unpacked/$binary" "$(field binary.sha256)"
chmod 0755 "$unpacked/$binary"
echo "$unpacked/$binary"
