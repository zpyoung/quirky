#!/bin/zsh
# usage: slots.sh
# Prints "ok" (exit 0) when another lane fits: fewer than LANE_CAP port lanes running, 1-minute load under
# LOAD_MAX and swap use under SWAP_MAX_MB. Otherwise prints "full" with the reason (exit 1).
source ${0:A:h}/_env.sh
lanes=$(quirky terminal list --json 2>/dev/null | python3 -c "
import json,sys
names={(t.get('worktreePath') or '').rstrip('/').split('/')[-1] for t in json.load(sys.stdin).get('result',{}).get('terminals',[]) if t.get('agentIdentity')=='omp'}
print(len([n for n in names if n.startswith('port-')]))")
load=$(sysctl -n vm.loadavg | awk '{printf "%d", $2}')
swap=$(sysctl vm.swapusage | sed -E 's/.*used = ([0-9.]+)M.*/\1/' | cut -d. -f1)
if (( lanes < LANE_CAP && load < LOAD_MAX && swap < SWAP_MAX_MB )); then echo "ok ($lanes lanes, load $load, swap ${swap}M)"; exit 0; fi
echo "full ($lanes/$LANE_CAP lanes, load $load/$LOAD_MAX, swap ${swap}M/${SWAP_MAX_MB}M)"; exit 1
