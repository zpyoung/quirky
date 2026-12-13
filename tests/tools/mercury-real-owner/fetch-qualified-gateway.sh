#!/usr/bin/env bash
# Gets the pinned, qualified (unsigned) Mercury gateway for CI-only real-owner tests and refuses it
# unless the archive, its detached manifest, the unpacked binary and its build record all match the pin.
#
# Usage: fetch-qualified-gateway.sh <out-dir> [artifact|rebuild|auto] [pin.json]
#   artifact  download the fork run's retained artifact (needs GH_TOKEN)
#   rebuild   rebuild from the pinned fork commit with its reproducible build (macOS arm64)
#   auto      the artifact while the fork still retains it, else a rebuild (default)
#   pin.json  the pin to check against; qualified-unsigned-gateway.json beside this script by default
# Writes the binary path to <out-dir>/binary-path.
set -euo pipefail

out="${1:?usage: fetch-qualified-gateway.sh <out-dir> [artifact|rebuild|auto]}"
source="${2:-auto}"
# a third argument or MERCURY_GATEWAY_PIN names another pin file, such as a paired protocol build
pin="${3:-${MERCURY_GATEWAY_PIN:-$(cd "$(dirname "$0")" && pwd)/qualified-unsigned-gateway.json}}"
pin="$(cd "$(dirname "$pin")" && pwd)/$(basename "$pin")"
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
rm -rf "$download" "$unpacked" "$out/binary-path"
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

expect() {
  local path="$1" want="$2" got
  got="$(shasum -a 256 "$path")"
  got="${got%% *}"
  if [ "$got" != "$want" ]; then
    echo "::error::$(basename "$path") sha256 $got does not match the pin $want" >&2
    exit 1
  fi
}
expect "$download/$archive" "$(field archive.sha256)"
expect "$download/$archive.manifest.json" "$(field manifestSha256)"
tar -xzf "$download/$archive" -C "$unpacked"
expect "$unpacked/$binary" "$(field binary.sha256)"
# the build record inside the archive, which the signing workflow cites; the detached manifest differs
expect "$unpacked/mercury-build.json" "$(field buildRecordSha256)"
chmod 0755 "$unpacked/$binary"
printf '%s\n' "$unpacked/$binary" > "$out/binary-path"
echo "fetch-qualified-gateway: $source build matches the pin" >&2
