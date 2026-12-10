#!/bin/zsh
# usage: watch-green.sh
# Returns when an open, non-draft port PR (title starts with "port(") has every check finished, no failure and
# at least one success, on a head not reported before. Prints "GREEN <pr> <sha> <mergeable> base=<base>".
# Cancelled checks don't count as failures. Each poll touches RUN/heartbeat so run-status.sh sees a live coordinator.
source ${0:A:h}/_env.sh
need_run
S=$RUN/green-seen.txt; touch "$S"
while true; do
  [ "$(cat "$RUN/status" 2>/dev/null)" = live ] || { echo "FINISHED $RUN"; exit 0; }
  touch "$RUN/heartbeat"
  out=$(gh pr list -R "$GH_REPO" --state open --limit 100 --json number,title,isDraft,headRefOid,mergeable,baseRefName,statusCheckRollup 2>/dev/null | python3 -c "
import json,sys
seen=set(open(sys.argv[1]).read().split())
for p in json.load(sys.stdin):
  if p['isDraft'] or not p['title'].startswith('port('): continue
  r=p.get('statusCheckRollup') or []
  if not r or any(c.get('status') not in (None,'COMPLETED') for c in r): continue
  if any(c.get('conclusion') in ('FAILURE','TIMED_OUT','STARTUP_FAILURE','ERROR') for c in r): continue
  if not any(c.get('conclusion')=='SUCCESS' for c in r): continue
  if f\"{p['number']}:{p['headRefOid']}\" in seen: continue
  print('GREEN', p['number'], p['headRefOid'], p['mergeable'], 'base='+p['baseRefName']); break
" "$S")
  if [ -n "$out" ]; then
    print -r -- "$out"; set -- ${=out}; echo "$2:$3" >> "$S"; exit 0
  fi
  sleep 90
done
