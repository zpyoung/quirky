#!/bin/zsh
# usage: lane-send.sh <lane> "<message>"
# Sends a message to the lane's omp lead (the first omp terminal in a worktree named port-<lane>...).
source ${0:A:h}/_env.sh
lane=${1:?usage: lane-send.sh <lane> <message>}; lane=port-${lane#port-}; msg=${2:?message required}
h=$(quirky terminal list --json | python3 -c "
import json,sys
lane=sys.argv[1]
for t in json.load(sys.stdin).get('result',{}).get('terminals',[]):
  n=(t.get('worktreePath') or '').rstrip('/').split('/')[-1]
  if t.get('agentIdentity')=='omp' and (n==lane or n.startswith(lane+'-pr')): print(t['handle']); break
" "$lane")
[ -n "$h" ] || { echo "no omp terminal for $lane (session gone? relaunch with launch-lane.sh)"; exit 3; }
quirky terminal send --terminal "$h" --text "Coordinator: $msg" --enter --json | grep -q '"ok": true' && echo sent || { echo "send failed"; exit 3; }
