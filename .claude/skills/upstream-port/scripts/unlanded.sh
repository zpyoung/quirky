#!/bin/zsh
# usage: unlanded.sh <lane> <merged-pr>...
# Before removing a lane worktree: reports uncommitted changes, then every commit on the lane's branches that
# is neither on main nor in a merged PR. A branch counts as the lane's when it is checked out in a port-<lane>
# worktree, is a PR's head, or is named in the lane report. For each leftover commit it says whether main
# already has the same file contents, because squash merges change commit IDs.
source ${0:A:h}/_env.sh
need_run
lane=${1:?usage: unlanded.sh <lane> <merged-pr>...}; lane=port-${lane#port-}; shift
git fetch -q origin
heads=(); branches=()
for pr in "$@"; do
  git fetch -q origin "pull/$pr/head:refs/review/$pr" --force && heads+=refs/review/$pr
  branches+=$(gh pr view "$pr" -R "$GH_REPO" --json headRefName -q .headRefName)
done
worktrees=(${(f)"$(git worktree list --porcelain | awk '/^worktree /{print $2}' | grep -E "/$lane(-pr[0-9]+)?$")"})
for w in $worktrees; do
  [ -z "$w" ] && continue
  dirty=$(git -C "$w" status --porcelain --untracked-files=no | wc -l | tr -d ' ')
  echo "worktree $w: $dirty uncommitted"
  b=$(git -C "$w" branch --show-current); [ -n "$b" ] && branches+=$b
done
[ -f "$RUN/reports/$lane.md" ] && branches+=(${(f)"$(grep -oE 'zpyoung/[A-Za-z0-9._/-]+' "$RUN/reports/$lane.md" | sort -u)"})
clean=1
for b in ${(u)branches}; do
  git rev-parse -q --verify "refs/heads/$b" >/dev/null || continue
  for c in ${(f)"$(git log --no-merges --format=%h "refs/heads/$b" --not origin/main $heads)"}; do
    [ -z "$c" ] && continue; clean=0
    echo "$b $c $(git log -1 --format=%s $c)"
    for f in ${(f)"$(git show --name-only --format= $c)"}; do
      git diff --quiet "$c" origin/main -- "$f" 2>/dev/null && echo "  same on main: $f" || echo "  differs:      $f"
    done
  done
done
(( clean )) && echo "nothing unlanded"
