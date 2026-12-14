#!/usr/bin/env bash
# Gets the pinned, qualified (unsigned) Mercury gateway for CI-only real-owner tests and refuses it
# unless the archive, its detached manifest, the unpacked binary and its build record all match the pin.
#
# Usage: fetch-qualified-gateway.sh <out-dir> [artifact|rebuild|auto] [pin]
#   artifact  download the fork run's retained artifact, and fail if it is gone (needs GH_TOKEN)
#   rebuild   rebuild from the pinned fork commit with its reproducible build (macOS arm64)
#   auto      the artifact while the fork still retains it, else a rebuild (default)
#   pin       a pin file in this folder (default qualified-unsigned-gateway.json, the legacy build)
# Writes the binary path to <out-dir>/binary-path and the digests it checked to <out-dir>/digests.json.
set -euo pipefail

usage="usage: fetch-qualified-gateway.sh <out-dir> [artifact|rebuild|auto] [pin]"
out="${1:?$usage}"
source="${2:-auto}"
pin_name="${3:-qualified-unsigned-gateway.json}"
case "$pin_name" in
  */* | .*) echo "fetch-qualified-gateway: pin must be a file name in $(dirname "$0")" >&2; exit 2 ;;
esac
pin="$(cd "$(dirname "$0")" && pwd)/$pin_name"
field() { node -e 'const p=require(process.argv[1]);console.log(process.argv[2].split(".").reduce((o,k)=>o[k],p))' "$pin" "$1"; }

repository="$(field repository)"
fork_sha="$(field forkSha)"
run_id="$(field runId)"
artifact="$(field artifact)"
archive="$(field archive.name)"
binary="$(field binary.name)"

mkdir -p "$out"
out="$(cd "$out" && pwd)"
download="$out/download"
unpacked="$out/unpacked"
rm -rf "$download" "$unpacked" "$out/binary-path" "$out/digests.json"
mkdir -p "$download" "$unpacked"

if [ "$source" = auto ]; then
  expired="$(gh api "repos/$repository/actions/runs/$run_id/artifacts" \
    --jq ".artifacts[] | select(.name == \"$artifact\") | .expired")" || expired=""
  if [ "$expired" = false ]; then source=artifact; else source=rebuild; fi
  echo "fetch-qualified-gateway: artifact expired=${expired:-unknown}; using $source" >&2
fi

case "$source" in
  artifact)
    gh run download "$run_id" -R "$repository" -n "$artifact" -D "$download"
    ;;
  rebuild)
    checkout="$out/fork"
    rm -rf "$checkout" "$out/build"
    git init -q "$checkout"
    git -C "$checkout" fetch -q --depth 1 "https://github.com/$repository.git" "$fork_sha"
    git -C "$checkout" checkout -q --detach FETCH_HEAD
    "$checkout/packaging/quirky/build-macos-arm64.sh" "$out/build"
    "$checkout/packaging/quirky/package.sh" "$out/build" "$download" >/dev/null
    ;;
  *)
    echo "fetch-qualified-gateway: unknown source $source" >&2
    exit 2
    ;;
esac

checked=()
expect() {
  local label="$1" path="$2" want="$3" got
  got="$(shasum -a 256 "$path")"
  got="${got%% *}"
  if [ "$got" != "$want" ]; then
    echo "::error::$label $(basename "$path") sha256 $got does not match the pin $want" >&2
    exit 1
  fi
  checked+=("$label" "$got")
  echo "fetch-qualified-gateway: $label $got" >&2
}
expect archive "$download/$archive" "$(field archive.sha256)"
expect manifest "$download/$archive.manifest.json" "$(field manifestSha256)"
tar -xzf "$download/$archive" -C "$unpacked"
expect binary "$unpacked/$binary" "$(field binary.sha256)"
# the build record inside the archive, which the signing workflow cites; the detached manifest differs
expect buildRecord "$unpacked/mercury-build.json" "$(field buildRecordSha256)"
chmod 0755 "$unpacked/$binary"
printf '%s\n' "$unpacked/$binary" > "$out/binary-path"
node -e '
  const [pin, source, ...pairs] = process.argv.slice(1)
  const digests = {}
  for (let i = 0; i < pairs.length; i += 2) digests[pairs[i]] = pairs[i + 1]
  const p = require(pin)
  console.log(JSON.stringify({ generation: p.generation, forkSha: p.forkSha, source, digests }, null, 2))
' "$pin" "$source" "${checked[@]}" > "$out/digests.json"
echo "fetch-qualified-gateway: $source build matches the $(field generation) pin" >&2
