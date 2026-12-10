#!/bin/zsh
# usage (from a lane worktree, after committing):
#   remote-check.sh typecheck node web cli | test <files> | lint <files> | l10n
# Pushes HEAD to the check host and runs the check there, so nothing heavy runs on this Mac. Uncommitted
# changes aren't included. Needs CHECK_HOST in config.env and check-host.sh installed on the box.
source ${0:A:h}/_env.sh
need CHECK_HOST
: ${CHECK_HOST_REPO:=quirky.git}; : ${CHECK_HOST_SCRIPT:='~/check.sh'}
top=$(git rev-parse --show-toplevel) || exit 2
lane=${top:t}; sha=$(git rev-parse HEAD)
[ -n "$(git status --porcelain --untracked-files=no)" ] && echo "[remote-check] note: uncommitted changes are not included"
git push -q -f "$CHECK_HOST:$CHECK_HOST_REPO" "${sha}:refs/heads/check/${lane}" || { echo "[remote-check] push to check host failed"; exit 3; }
exec ssh -o BatchMode=yes -o ServerAliveInterval=30 "$CHECK_HOST" "$CHECK_HOST_SCRIPT $lane $sha ${(q)@}"
