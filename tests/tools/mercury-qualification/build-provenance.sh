#!/usr/bin/env bash
# Builds hermes-gateway at the pinned Mercury revision and records sanitized build provenance.
# Usage: build-provenance.sh <mercury-checkout> <out-dir>
set -euo pipefail

src=$(cd "$1" && pwd)
out=$2
mkdir -p "$out"
out=$(cd "$out" && pwd)

pin=${MERCURY_PIN:?MERCURY_PIN is required}
upstream=${MERCURY_UPSTREAM:-https://github.com/itsflownium/mercury-hermes-rust-rewrite.git}
features=${MERCURY_FEATURES:-default}

cd "$src"
head=$(git rev-parse HEAD)
if [[ "$head" != "$pin"* ]]; then
  echo "checked-out revision $head does not match pin $pin" >&2
  exit 1
fi

git remote add upstream "$upstream" 2>/dev/null || true
git fetch --quiet --filter=blob:none upstream main
upstream_head=$(git rev-parse upstream/main)
read -r fork_only upstream_only < <(git rev-list --left-right --count "$head...upstream/main")
if git merge-base --is-ancestor "$head" upstream/main; then pin_in_upstream=true; else pin_in_upstream=false; fi
upstream_hermes_ref=$(cat upstream/UPSTREAM_REF 2>/dev/null || echo unknown)

feature_args=()
if [[ "$features" != default ]]; then
  feature_args=(--no-default-features --features "$features")
fi

started=$(date +%s)
cargo build --locked --release -p hermes-gateway --bin hermes-gateway --timings ${feature_args[@]+"${feature_args[@]}"} \
  2> >(tee "$out/cargo-build.log" >&2)
finished=$(date +%s)

bin="$src/target/release/hermes-gateway"
cp "$bin" "$out/hermes-gateway"
cp target/cargo-timings/cargo-timing.html "$out/cargo-timing.html" 2>/dev/null || true

otool -L "$bin" | tail -n +2 | awk '{print $1}' > "$out/linked-libraries.txt"
cargo tree --locked -p hermes-gateway -e normal --prefix none ${feature_args[@]+"${feature_args[@]}"} | sed 's/ (\*)//' | sort -u > "$out/cargo-tree.txt"
codesign -dv "$bin" > "$out/codesign.txt" 2>&1 || true
strings -a "$bin" | grep -iE 'python|hermes-python-host|\.hermes/|uv run' | sort -u | head -200 > "$out/binary-python-strings.txt" || true

lock_sha=$(shasum -a 256 Cargo.lock | awk '{print $1}')
bin_sha=$(shasum -a 256 "$bin" | awk '{print $1}')
bin_size=$(stat -f %z "$bin")

node - "$out/provenance.json" <<EOF
const fs = require('node:fs')
const lines = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean)
const doc = {
  mercury: {
    repository: 'zpyoung/mercury-hermes-rust-rewrite',
    pin: '$head',
    upstream_repository: '$upstream',
    upstream_main: '$upstream_head',
    pin_is_ancestor_of_upstream_main: $pin_in_upstream,
    commits_only_in_fork_pin: $fork_only,
    commits_only_in_upstream_main: $upstream_only,
    hermes_agent_upstream_ref: '$upstream_hermes_ref',
  },
  toolchain: {
    rustc: \`$(rustc -Vv | tr '\n' ';')\`,
    cargo: '$(cargo -V)',
    host: '$(uname -sm)',
    macos: '$(sw_vers -productVersion)',
    xcode: \`$(xcodebuild -version 2>/dev/null | tr '\n' ' ')\`,
  },
  build: {
    command: 'cargo build --locked --release -p hermes-gateway --bin hermes-gateway ${feature_args[*]:-}',
    features: '$features',
    profile: 'release (strip = true, from workspace Cargo.toml)',
    rustflags: process.env.RUSTFLAGS ?? null,
    cargo_lock_sha256: '$lock_sha',
    seconds: $((finished - started)),
    target_cache_restored: '${CARGO_CACHE_HIT:-false}' === 'true',
  },
  binary: {
    sha256: '$bin_sha',
    bytes: $bin_size,
    linked_libraries: lines('$out/linked-libraries.txt'),
    crate_count: lines('$out/cargo-tree.txt').length,
    python_related_strings: lines('$out/binary-python-strings.txt').length,
  },
}
fs.writeFileSync(process.argv[2], JSON.stringify(doc, null, 2) + '\n')
EOF
cat "$out/provenance.json"
