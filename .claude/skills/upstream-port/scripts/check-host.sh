#!/bin/bash
# Installed on the Linux check host as ~/check.sh; remote-check.sh calls it over ssh.
# usage: check.sh <lane> <sha> <action> [args...]
#   actions: typecheck <node|web|cli|e2e>... | test <files>... | lint <files>... | l10n
# Setup on the box: Node 24 and pnpm on PATH (or in ~/node24/bin), and a bare repo ~/quirky.git that
# remote-check.sh pushes to. Each lane gets a worktree in ~/checks/<lane>; at most two checks run at once.
set -uo pipefail
export PATH=$HOME/node24/bin:$PATH
lane=$1; sha=$2; action=$3; shift 3
[[ "$lane" =~ ^[A-Za-z0-9._-]+$ ]] || { echo "bad lane"; exit 2; }
[[ "$sha" =~ ^[0-9a-f]{7,40}$ ]] || { echo "bad sha"; exit 2; }
exec 9>"$HOME/check-slot-$(( RANDOM % 2 )).lock"
echo "[check] waiting for a slot..."; flock 9; echo "[check] running $action on $lane@${sha:0:10}"
W=$HOME/checks/$lane
if [ ! -d "$W" ]; then git -C ~/quirky.git worktree add -q --detach "$W" "$sha" || exit 3; fi
cd "$W" && git checkout -q --detach --force "$sha" && git clean -qfd -e node_modules -e .check-lock-hash || exit 3
lock_now=$(sha1sum pnpm-lock.yaml | cut -c1-40)
if [ "$(cat .check-lock-hash 2>/dev/null)" != "$lock_now" ]; then
  echo "[check] installing dependencies"
  pnpm install --frozen-lockfile --prefer-offline >/tmp/check-install-$lane.log 2>&1 || { tail -30 /tmp/check-install-$lane.log; exit 4; }
  echo "$lock_now" > .check-lock-hash
fi
pnpm run --silent build:packages >/dev/null 2>&1 || { echo "[check] build:packages failed"; pnpm run build:packages 2>&1 | tail -20; exit 5; }
case "$action" in
  typecheck) rc=0; for p in "${@:-node}"; do echo "== typecheck:$p"; pnpm run --silent "typecheck:$p" || rc=1; done; exit $rc ;;
  test) QUIRKY_ALLOW_LOCAL_TESTS=1 pnpm exec vitest run --config config/vitest.config.ts "$@" ;;
  lint) pnpm exec oxlint "$@" ;;
  l10n) pnpm run --silent sync:localization-runtime-catalog && git status --short -- src/renderer/src/i18n ;;
  *) echo "unknown action $action"; exit 2 ;;
esac
