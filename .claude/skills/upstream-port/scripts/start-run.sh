#!/bin/zsh
# usage: start-run.sh <proposal-date>     e.g. start-run.sh 2026-12-15
# Creates the run folder for the approved proposal docs/upstream-review/<date>.md on origin/main, writes the
# lane rules with this run's range and paths, fetches upstream tags, and marks the run live.
source ${0:A:h}/_env.sh
need UPSTREAM_CLONE
date=${1:?usage: start-run.sh <proposal-date>}
[[ "$date" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || { echo "bad date"; exit 2; }
git fetch -q origin
version() { git show "$BASE:docs/upstream-review/$1" 2>/dev/null | grep -oE 'v[0-9]+\.[0-9]+\.[0-9]+' | head -1; }
from=$(version last-port.md); to=$(version last-review.md)
[ -n "$from" ] && [ -n "$to" ] || { echo "last-port.md or last-review.md missing on $BASE"; exit 2; }
[ "$(printf '%s\n%s\n' "$from" "$to" | sort -V | tail -1)" = "$from" ] && { echo "nothing approved and unported (ported through $from, reviewed through $to)"; exit 1; }
proposal=docs/upstream-review/$date.md; changes=docs/upstream-review/$date-orca-changes.md
git cat-file -e "$BASE:$proposal" 2>/dev/null || { echo "$proposal is not on $BASE (proposal not merged?)"; exit 2; }
run=$ROOT/$date
[ "$(cat "$run/status" 2>/dev/null)" = live ] && { echo "$run is already live; use run-status.sh to resume it"; exit 2; }
git -C "$UPSTREAM_CLONE" fetch -q --tags origin
# lanes call scripts from ROOT/bin so they keep working after the coordinator's worktree is removed
rm -rf "$ROOT/bin" && cp -R "$SCRIPTS" "$ROOT/bin" && chmod +x "$ROOT"/bin/*.sh
mkdir -p "$run/reports"
touch "$run/green-seen.txt" "$run/decisions.md" "$run/lanes.txt" "$run/heartbeat"
sed -e "s|{{FROM}}|$from|g" -e "s|{{TO}}|$to|g" -e "s|{{RUN}}|$run|g" -e "s|{{UPSTREAM}}|$UPSTREAM_CLONE|g" \
    -e "s|{{PROPOSAL}}|$proposal|g" -e "s|{{CHANGES}}|$changes|g" -e "s|{{SCRIPTS}}|$ROOT/bin|g" -e "s|{{REPO}}|$GH_REPO|g" \
    "${SCRIPTS:h}/references/lane-rules.md" > "$run/lane-rules.md"
echo "$from $to" > "$run/range"
echo live > "$run/status"
ln -sfn "$run" "$ROOT/current"
echo "run $run: $from..$to"
