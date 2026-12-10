#!/bin/zsh
# usage: nudge-idle.sh      (run in the background; stops when the run finishes)
# omp ends its turn after each step. Every 15 minutes this sends a go-ahead to idle ("OMP ready") lane leads
# whose report names an open port PR that is failing or conflicting, at most once per lane per 30 minutes.
source ${0:A:h}/_env.sh
need_run
typeset -A last
MSG="Coordinator (auto): you're idle but one of your PRs is red or conflicting. Without waiting for me: merge origin/main, fix real failures using the check host, push once, and continue until CI is green. If every PR is green or merged and the lane is done, make sure your report says 'Status: ready for review' and stay idle."
while [ "$(cat "$RUN/status" 2>/dev/null)" = live ]; do
  touch "$RUN/heartbeat"
  now=$(date +%s)
  red=(${(f)"$(gh pr list -R "$GH_REPO" --state open --limit 100 --json number,title,mergeable,statusCheckRollup -q '.[] | select(.title|startswith("port(")) | select(.mergeable=="CONFLICTING" or ([.statusCheckRollup[]? | select(.conclusion=="FAILURE")] | length) > 0) | .number' 2>/dev/null)"})
  quirky terminal list --json 2>/dev/null | python3 -c "
import json,sys
for t in json.load(sys.stdin).get('result',{}).get('terminals',[]):
  n=(t.get('worktreePath') or '').rstrip('/').split('/')[-1]
  if t.get('agentIdentity')=='omp' and n.startswith('port-') and (t.get('title') or '').strip()=='OMP ready': print(t['handle'], n)
" | sort -k2 -u | while read -r h n; do
    lane=${n%-pr<->}; report=$RUN/reports/$lane.md
    [ -f "$report" ] || continue
    hit=0; for pr in $red; do grep -q "/pull/$pr\b" "$report" && hit=1; done
    (( hit )) || continue
    (( now - ${last[$lane]:-0} < 1800 )) && continue
    quirky terminal send --terminal "$h" --text "$MSG" --enter --json 2>/dev/null | grep -q '"ok": true' && last[$lane]=$now
  done
  sleep 900
done
