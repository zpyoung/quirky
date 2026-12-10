#!/bin/zsh
# usage: run-status.sh            prints "none", "resume <run>" or "live <run>" (exit 1 when live)
#        run-status.sh --finish   marks the current run done
# A run is live while its coordinator's watcher touches RUN/heartbeat; after 30 minutes without one, a new
# coordinator may resume it.
source ${0:A:h}/_env.sh
if [ "$1" = --finish ]; then
  need_run; echo done > "$RUN/status"; rm -f "$ROOT/current"; echo "finished $RUN"; exit 0
fi
[ -z "$RUN" ] || [ ! -d "$RUN" ] || [ "$(cat "$RUN/status" 2>/dev/null)" != live ] && { echo none; exit 0; }
age=$(( $(date +%s) - $(stat -f %m "$RUN/heartbeat" 2>/dev/null || echo 0) ))
if (( age < 1800 )); then echo "live $RUN"; exit 1; fi
echo "resume $RUN"
