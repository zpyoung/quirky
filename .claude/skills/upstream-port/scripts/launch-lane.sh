#!/bin/zsh
# usage: launch-lane.sh <lane> [--pr <number>]
# Starts an omp lead for RUN/port-<lane>.md in a new Quirky worktree off origin/main. With --pr, the lead
# only finishes that open PR (merge main, fix CI, push) because the lane's original session or worktree is gone.
source ${0:A:h}/_env.sh
need_run; need QUIRKY_REPO
lane=${1:?usage: launch-lane.sh <lane> [--pr <n>]}; lane=${lane#port-}
[[ "$lane" =~ ^[a-z0-9-]+$ ]] || { echo "bad lane name"; exit 2; }
brief=$RUN/port-$lane.md
[ -f "$brief" ] || { echo "write $brief first"; exit 2; }
name=port-$lane
prompt="You lead the Quirky upstream-port lane port-$lane. Read $RUN/lane-rules.md first, then $brief, and follow both exactly. Keep $RUN/reports/port-$lane.md current and put 'Status: ready for review' under its title when the lane is done. Work without stopping to ask; the coordinator reviews and merges."
if [ "$2" = --pr ]; then
  pr=${3:?--pr needs a number}; [[ "$pr" =~ ^[0-9]+$ ]] || { echo "bad PR number"; exit 2; }
  branch=$(gh pr view "$pr" -R "$GH_REPO" --json headRefName -q .headRefName) || exit 3
  name=port-$lane-pr$pr
  prompt="You finish PR #$pr ($branch) for the Quirky upstream-port lane port-$lane. Read $RUN/lane-rules.md and $brief first. Then: git fetch origin; git checkout -B $branch origin/$branch; merge origin/main and resolve conflicts keeping the reviewed behavior; run the check host on what you touched; push once; watch gh pr checks $pr -R $GH_REPO and fix real failures. Note what you did in $RUN/reports/port-$lane.md and stop when the PR is green."
fi
quirky worktree create --name "$name" --repo "$QUIRKY_REPO" --base-branch origin/main --no-parent \
  --agent omp --surface terminal --prompt "$prompt" --json | python3 -c "import json,sys; d=json.load(sys.stdin); print('launched' if d.get('ok') else d)"
