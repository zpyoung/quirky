# Sourced by the upstream-port scripts. Sets ROOT (shared run state outside the repo), RUN (the current run
# folder, if any), SCRIPTS, and the settings from ROOT/config.env, which holds machine-specific values that
# must not be committed (see config.env.example).
common=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || { echo "run inside a quirky checkout or worktree" >&2; exit 2; }
ROOT=${UPSTREAM_PORT_ROOT:-$common/upstream-port}
BASE=${UPSTREAM_PORT_BASE:-origin/main}
mkdir -p "$ROOT"
[ -f "$ROOT/config.env" ] && source "$ROOT/config.env"
: ${GH_REPO:=zpyoung/quirky}
: ${LANE_CAP:=8}
: ${LOAD_MAX:=40}
: ${SWAP_MAX_MB:=6000}
RUN=${UPSTREAM_PORT_RUN:-}
[ -z "$RUN" ] && [ -L "$ROOT/current" ] && RUN=$(readlink "$ROOT/current")
SCRIPTS=${0:A:h}
unset GITHUB_TOKEN
# a version-manager shim can make plain python3 fail, so use the first interpreter that runs
for PY in "$(whence -p python3)" /opt/homebrew/bin/python3 /usr/bin/python3; do [ -x "$PY" ] && "$PY" -c '' 2>/dev/null && break; done
python3() { "$PY" "$@"; }

need_run() { [ -n "$RUN" ] && [ -d "$RUN" ] || { echo "no current run; start one with start-run.sh" >&2; exit 2; } }
need() { for v in "$@"; do [ -n "${(P)v}" ] || { echo "set $v in $ROOT/config.env" >&2; exit 2; }; done }
