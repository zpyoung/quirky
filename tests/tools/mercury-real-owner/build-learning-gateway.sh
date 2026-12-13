#!/usr/bin/env bash
# Builds the unsigned Quirky managed gateway from the fork commit pinned in
# learning-gateway-source.json, for CI-only memory and skill protocol tests. A development branch
# has no retained, digest-pinned package yet, so the pin is the source commit itself; the build is
# the fork's own reproducible packaging script, which reads no secrets and signs nothing.
#
# Usage: build-learning-gateway.sh <out-dir>
# Writes the binary path to <out-dir>/binary-path and its sha256 to <out-dir>/binary-sha256.
set -euo pipefail

out="${1:?usage: build-learning-gateway.sh <out-dir>}"
pin="$(cd "$(dirname "$0")" && pwd)/learning-gateway-source.json"
field() { node -e 'console.log(require(process.argv[1])[process.argv[2]])' "$pin" "$1"; }
repository="$(field repository)"
fork_sha="$(field forkSha)"
[[ "$fork_sha" =~ ^[0-9a-f]{40}$ ]] || { echo "::error::the pin names no full commit" >&2; exit 1; }

mkdir -p "$out"
out="$(cd "$out" && pwd)"
checkout="$out/fork"
if [ ! -d "$checkout/.git" ]; then
  git init -q "$checkout"
fi
git -C "$checkout" fetch -q --depth 1 "https://github.com/$repository.git" "$fork_sha"
git -C "$checkout" checkout -q --force --detach FETCH_HEAD
[ "$(git -C "$checkout" rev-parse HEAD)" = "$fork_sha" ] || { echo "::error::fetched another commit" >&2; exit 1; }
rm -rf "$out/build"
"$checkout/packaging/quirky/build-macos-arm64.sh" "$out/build"
binary="$out/build/hermes-gateway"
chmod 0755 "$binary"
printf '%s\n' "$binary" > "$out/binary-path"
shasum -a 256 "$binary" | cut -d' ' -f1 > "$out/binary-sha256"
echo "build-learning-gateway: built $repository@$fork_sha" >&2
