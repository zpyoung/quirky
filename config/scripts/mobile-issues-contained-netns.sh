#!/bin/bash
set -euo pipefail
if [[ $1 == run || $1 == attachments || $1 == fixtures ]]; then
  runner_node=$(command -v node)
fi
export PATH=/usr/sbin:/usr/bin:/sbin:/bin

fail() {
  printf 'Contained mobile Issues refused: %s\n' "$*" >&2
  exit 1
}

script="$(realpath "$0")"
netns() { readlink /proc/self/ns/net; }

readonly -a forwarding_and_proxy=(
  ipv4/ip_forward ipv6/conf/all/forwarding
  ipv4/conf/{all,default,lo}/{forwarding,proxy_arp,proxy_arp_pvlan}
  ipv6/conf/{default,lo}/forwarding ipv6/conf/{all,default,lo}/proxy_ndp
)
readonly -a firewall_commands=(iptables-nft ip6tables-nft)

assert_routes() {
  ip -j -d address show | jq -e '
    length == 1 and .[0].ifname == "lo" and .[0].link_type == "loopback"
    and (.[0].flags | index("UP") != null and index("LOOPBACK") != null)
    and ([.[0].addr_info[] | [.family, .local, .prefixlen, .scope]] | sort)
      == [["inet", "127.0.0.1", 8, "host"], ["inet6", "::1", 128, "host"]]
  ' >/dev/null || fail 'interface/address inventory is not exactly loopback'
  ip -4 -j route show table all | jq -e '
    length > 0 and all(.dev == "lo" and .gateway == null
      and (.dst | test("^127\\.[0-9.]+(/[0-9]+)?$")))
  ' >/dev/null || fail 'unexpected IPv4 route'
  ip -6 -j route show table all | jq -e '
    length > 0 and all(.dev == "lo" and .gateway == null and (.dst == "::1" or .dst == "::1/128"))
  ' >/dev/null || fail 'unexpected IPv6 route'
  ip -4 -j route get 127.0.0.1 | jq -e '
    length == 1 and .[0].dev == "lo" and .[0].type == "local" and .[0].gateway == null
  ' >/dev/null || fail 'advertised address does not route locally over loopback'
}

read_setting() {
  local setting=$1 value
  value=$(cat "/proc/sys/net/$setting") || fail "net.${setting//\//.} unavailable"
  [[ $value =~ ^[0-9]+$ ]] || fail "net.${setting//\//.} did not return an integer"
  printf '%s\n' "$value"
}

assert_topology() {
  assert_routes
  local setting value
  for setting in "${forwarding_and_proxy[@]}"; do
    value=$(read_setting "$setting") || exit 1
    [[ $value == 0 ]] || fail "net.${setting//\//.}=$value; expected 0"
  done
}

assert_firewall() {
  local inside=$1 scratch=$2 firewall rules
  local expected=$'-P INPUT DROP\n-P FORWARD DROP\n-P OUTPUT DROP\n-A INPUT -i lo -j ACCEPT\n-A OUTPUT -o lo -j ACCEPT'
  [[ $(netns) == "$inside" ]] || fail 'firewall inspection entered the wrong namespace'
  for firewall in "${firewall_commands[@]}"; do
    rules=$(XTABLES_LOCKFILE="$scratch/xtables.lock" "$firewall" -S) || fail "cannot inspect $firewall sandbox policy"
    [[ $rules == "$expected" ]] || fail "$firewall policy is not loopback-only with default DROP"
  done
}

initialize_network() {
  local runner_ns=$1 scratch=$2 inside setting value firewall
  local -a enabled=()
  inside=$(netns)
  [[ $$ == 1 && $(id -u) == 0 && $runner_ns =~ ^net:\[[0-9]+\]$ && $inside =~ ^net:\[[0-9]+\]$ &&
    $(readlink /proc/self/fd/0) == "$runner_ns" && $(readlink /proc/1/ns/net) == "$inside" &&
    $inside != "$runner_ns" ]] || fail 'not in a fresh PID and network namespace distinct from the pinned runner'
  ip link set dev lo up || fail 'cannot bring up disposable loopback'
  assert_routes
  assert_empty
  printf 'Namespace initialization: runner=%s isolated=%s; loopback only and no external routes\n' "$runner_ns" "$inside"

  for setting in "${forwarding_and_proxy[@]}"; do
    value=$(read_setting "$setting") || exit 1
    if [[ $value != 0 ]]; then
      printf 'Inherited net.%s=%s in %s; requires 0\n' "${setting//\//.}" "$value" "$inside"
      enabled+=("$setting")
    fi
  done
  for firewall in "${firewall_commands[@]}"; do
    command -v "$firewall-restore" >/dev/null || fail "$firewall-restore unavailable"
  done
  for setting in "${enabled[@]}"; do
    value=$(read_setting "$setting") || exit 1
    # Changing global forwarding may already have reset a per-interface setting.
    if [[ $value != 0 ]]; then
      printf '0\n' >"/proc/sys/net/$setting" || fail "cannot set net.${setting//\//.}=0 in $inside"
    fi
  done
  for firewall in "${firewall_commands[@]}"; do
    XTABLES_LOCKFILE="$scratch/xtables.lock" "$firewall-restore" --noflush <<'RULES' || fail "cannot install $firewall sandbox policy"
*filter
:INPUT DROP [0:0]
:FORWARD DROP [0:0]
:OUTPUT DROP [0:0]
-A INPUT -i lo -j ACCEPT
-A OUTPUT -o lo -j ACCEPT
COMMIT
RULES
  done
  assert_topology
  assert_firewall "$inside" "$scratch"
  printf 'Namespace initialized: %s; no forwarding/proxy, default DROP except loopback input/output\n' "$inside"
}

assert_empty() {
  local network sockets
  network=$(ss -H -lntu) || fail 'cannot read network listeners'
  sockets=$(ss -H -lx | awk '$5 ~ /^@/ {print $5}') || fail 'cannot read abstract Unix listeners'
  [[ -z $network && -z $sockets ]] || fail 'pre-existing network or abstract Unix listener'
}

socket_row() {
  local port=$1 listeners row
  listeners=$(ss -H -lntu) || fail 'could not read namespace listener table'
  awk -v port="$port" '
    $1 == "tcp" && $5 == "0.0.0.0:" port { count++; next }
    $5 !~ /^(127\.0\.0\.1|\[::1\]):[0-9]+$/ { bad = 1 }
    END { exit (bad || count != 1) }
  ' <<<"$listeners" || fail 'unexpected listener in contained namespace'
  row=$(ss -4 -H -lntpe "sport = :$port") || fail 'could not read RPC socket details'
  [[ $row != *$'\n'* && $row =~ [[:space:]]0\.0\.0\.0:$port[[:space:]] && $row =~ [[:space:]]ino:([0-9]+)[[:space:]] ]] || fail 'not exactly one owned IPv4 wildcard RPC socket'
  printf '%s\n' "$row"
}

check_privileges() {
  local pid=$1 uid=$2 gid=$3
  awk -v uid="$uid" -v gid="$gid" '
    $1 == "Uid:" { u = ($2 == uid && $3 == uid && $4 == uid && $5 == uid) }
    $1 == "Gid:" { g = ($2 == gid && $3 == gid && $4 == gid && $5 == gid) }
    $1 == "Groups:" { groups = NF == 1 }
    $1 ~ /^Cap(Eff|Prm|Inh|Bnd|Amb):$/ { if ($2 !~ /^0+$/) bad = 1; caps++ }
    $1 == "NoNewPrivs:" { nnp = $2 == 1 }
    END { exit !(u && g && groups && caps == 5 && !bad && nnp) }
  ' "/proc/$pid/status" || fail 'process is not the unprivileged runner identity'
}

checkpoint() {
  local phase=$1 path=$2 runner_ns=$3 owner=$4 port=$5 inside row inode=0 ack
  inside=$(netns)
  [[ $inside != "$runner_ns" && $(id -u) != 0 ]] || fail 'checkpoint outside isolated unprivileged namespace'
  check_privileges "$BASHPID" "$(id -u)" "$(id -g)"
  assert_topology
  if [[ $phase == preboot || $phase == replacement-preboot ]]; then
    local env_keys
    env_keys=$(tr '\0' '\n' </proc/1/environ | cut -d= -f1 | sort) || fail 'cannot read the build runner environment'
    [[ $env_keys == $'CI\nGIT_CONFIG_NOSYSTEM\nHOME\nLANG\nPATH\nPLAYWRIGHT_BROWSERS_PATH\nQUIRKY_ISSUES_CHECKPOINT_DIR\nQUIRKY_ISSUES_OUTER_NETNS\nQUIRKY_ISSUES_PAIRED_PROOF_DIR\nTMPDIR\nXDG_RUNTIME_DIR' ]] || fail 'isolated runner inherited unexpected environment keys'
    [[ $HOME == "$path/home" && $TMPDIR == "$path/tmp" && $XDG_RUNTIME_DIR == "$path/run" ]] || fail 'isolated runner did not start with scratch directories'
    assert_empty
  else
    [[ $(readlink "/proc/$owner/ns/net") == "$inside" ]] || fail 'RPC PID in wrong namespace'
    check_privileges "$owner" "$(id -u)" "$(id -g)"
    row=$(socket_row "$port")
    [[ $row == *"pid=$owner,"* && $row =~ [[:space:]]ino:([0-9]+)[[:space:]] ]] || fail 'RPC socket not owned by launched PID inside namespace'
    inode=${BASH_REMATCH[1]}
  fi
  printf '%s %s %s %s %s\n' "$phase" "$inside" "$owner" "$port" "$inode" >"$path/checkpoint"
  read -r ack <"$path/approved"
  [[ $ack == "$phase $inside $inode" ]] || fail 'runner-side checkpoint not approved'
  printf 'Inside checkpoint %s: namespace=%s pid=%s port=%s inode=%s\n' "$phase" "$inside" "$owner" "$port" "$inode"
}

observe() {
  local path=$1 runner_ns=$2 uid=$3 gid=$4 mode=$5 expected phase inside pid port inode extra
  local pinned_ns= anchor= pinned_socket= host_owner= host_row fd env_keys outside
  local -a root=(sudo -n /usr/bin/env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin)
  local -a phases=(preboot before-pairing paired)
  if [[ $mode == attachments ]]; then
    phases+=(replacement-preboot replacement-before-pairing replacement-paired)
  else
    phases+=(before-render rendered)
  fi
  for expected in "${phases[@]}"; do
    read -r phase inside pid port inode extra <"$path/checkpoint"
    [[ $phase == "$expected" && $inside =~ ^net:\[([0-9]+)\]$ && $inside != "$runner_ns" && -z $extra ]] || fail 'unexpected checkpoint or network namespace'
    [[ $(netns) == "$runner_ns" && $("${root[@]}" readlink /proc/1/ns/net) == "$runner_ns" ]] || fail 'outside observer not in runner namespace'
    if [[ $phase == preboot || $phase == replacement-preboot ]]; then
      [[ $pid == 0 && $port == 0 && $inode == 0 ]] || fail 'unexpected preboot socket'
      if [[ $phase == preboot ]]; then
        pinned_ns=$inside
        anchor=$("${root[@]}" lsns -t net -n -r -o NS,PID | awk -v ns="${BASH_REMATCH[1]}" '$1 == ns {print $2}')
        [[ $anchor =~ ^[1-9][0-9]*$ ]] || fail 'cannot identify namespace from the runner'
      fi
      pinned_socket=
      host_owner=
    else
      [[ $pid =~ ^[1-9][0-9]*$ && $port =~ ^[1-9][0-9]{0,4}$ && $inode =~ ^[1-9][0-9]*$ && $port -le 65535 ]] || fail 'invalid checkpoint socket'
    fi
    [[ $inside == "$pinned_ns" && $("${root[@]}" readlink "/proc/$anchor/ns/net") == "$inside" ]] || fail 'disposable namespace changed'
    local -a inspect=("${root[@]}" nsenter --target "$anchor" --net -- /bin/bash "$script")
    "${inspect[@]}" topology
    "${inspect[@]}" firewall "$inside" "$path"
    if [[ $phase == preboot || $phase == replacement-preboot ]]; then
      "${inspect[@]}" empty
    else
      host_row=$("${inspect[@]}" socket "$port")
      [[ $host_row =~ [[:space:]]ino:([0-9]+)[[:space:]] && ${BASH_REMATCH[1]} == "$inode" && $host_row =~ pid=([0-9]+),fd=([0-9]+) ]] || fail 'runner observer did not find the same kernel socket'
      host_owner=${BASH_REMATCH[1]}
      fd=${BASH_REMATCH[2]}
      [[ $("${root[@]}" readlink "/proc/$host_owner/ns/net") == "$inside" && $("${root[@]}" readlink "/proc/$host_owner/fd/$fd") == "socket:[$inode]" ]] || fail 'runner PID does not own socket in the isolated namespace'
      if [[ -z $pinned_socket ]]; then
        pinned_socket="$pid $port $inode $host_owner"
      fi
      [[ $pinned_socket == "$pid $port $inode $host_owner" ]] || fail 'RPC owner or socket changed without an empty namespace checkpoint'
      awk -v inner="$pid" '$1 == "NSpid:" && NF == 3 && $3 == inner { found = 1 } END { exit !found }' "/proc/$host_owner/status" || fail 'PID namespaces disagree on the RPC owner'
      check_privileges "$host_owner" "$uid" "$gid"
      env_keys=$("${root[@]}" cat "/proc/$host_owner/environ" | tr '\0' '\n' | cut -d= -f1 | sort)
      [[ $env_keys == $'GIT_CONFIG_NOSYSTEM\nHOME\nLANG\nNODE_ENV\nPATH\nQUIRKY_BACKGROUND_LAUNCH\nQUIRKY_USER_DATA\nTMPDIR\nXDG_RUNTIME_DIR' ]] || fail 'RPC process inherited unexpected environment keys'
      outside=$(ss -H -lntpe "sport = :$port") || fail 'cannot check runner listener table'
      [[ -z $outside ]] || fail 'same port is listening in the runner namespace'
    fi
    printf 'Outside checkpoint %s: runner=%s isolated=%s host-pid=%s port=%s inode=%s; loopback-only, no forward/proxy, default DROP, RPC absent from runner\n' \
      "$phase" "$runner_ns" "$inside" "${host_owner:-none}" "$port" "$inode"
    printf '%s %s %s\n' "$phase" "$inside" "$inode" >"$path/approved"
  done
}

case "$1" in
  topology) assert_topology ;;
  firewall) assert_firewall "$2" "$3" ;;
  empty) assert_empty ;;
  socket) socket_row "$2" ;;
  observe) observe "${@:2}" ;;
  checkpoint) checkpoint "${@:2}" ;;
  isolate)
    mode=$2 uid=$3 gid=$4 runner_ns=$5 scratch=$6 node=$7
    [[ $uid =~ ^[1-9][0-9]*$ && ( $mode == fixtures || $mode == run || $mode == attachments ) ]] || fail 'invalid isolation mode or runner UID'
    initialize_network "$runner_ns" "$scratch"
    isolated=(
      /usr/bin/setpriv --reuid="$uid" --regid="$gid" --clear-groups --no-new-privs --bounding-set=-all
      /usr/bin/env -i PATH=/usr/bin:/bin HOME="$scratch/home" TMPDIR="$scratch/tmp" XDG_RUNTIME_DIR="$scratch/run"
      LANG=C.UTF-8 CI=true GIT_CONFIG_NOSYSTEM=1 PLAYWRIGHT_BROWSERS_PATH="$8"
    )
    if [[ $mode == fixtures ]]; then
      exec "${isolated[@]}" QUIRKY_MOBILE_WEB_APP_DEPS_REQUIRED=1 \
        "$node" node_modules/vitest/vitest.mjs run --config config/vitest.config.ts --project node \
        config/scripts/mobile-web-app-tasks-render.test.mjs \
        src/main/ipc/github-pr-refresh-routing.test.ts \
        src/main/issues/pr-issue-dormant-reconciliation.test.ts \
        src/main/issues/pr-issue-linking.test.ts \
        src/main/issues/pr-issue-linking-provider.test.ts \
        src/main/issues/issues-service.test.ts \
        src/main/startup/main-process-ready-duplicate-pty-repair.test.ts \
        src/main/quirkyd/quirkyd-duplicate-pty-repair-startup.test.ts </dev/null
    fi
    test_file=config/scripts/mobile-issues-paired.ts
    if [[ $mode == attachments ]]; then
      test_file=config/scripts/mobile-issues-paired-attachments.ts
    fi
    exec "${isolated[@]}" \
      QUIRKY_ISSUES_PAIRED_PROOF_DIR="$9" QUIRKY_ISSUES_OUTER_NETNS="$runner_ns" QUIRKY_ISSUES_CHECKPOINT_DIR="$scratch" \
      "$node" node_modules/vitest/vitest.mjs run --config config/vitest.mobile-issues-paired.config.ts "$test_file" </dev/null
    ;;
  run|attachments|fixtures)
    [[ $(uname -s) == Linux && ${RUNNER_ENVIRONMENT:-} == github-hosted && $(id -u) != 0 ]] || fail 'expected non-root Linux GitHub-hosted runner'
    mode=$1 uid=$(id -u) gid=$(id -g) runner_ns=$(netns)
    runner_init=$(sudo -n /usr/bin/readlink /proc/1/ns/net) || fail 'cannot read runner PID 1 namespace'
    [[ $runner_init == "$runner_ns" ]] || fail "entry point $runner_ns differs from runner PID 1 $runner_init"
    scratch=$(mktemp -d "$RUNNER_TEMP/paired-issues.XXXXXX")
    trap 'rm -rf "$scratch"' EXIT
    mkdir -m 700 "$scratch"/{home,tmp,run}
    isolate=(
      sudo -n /usr/bin/env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin
      /usr/bin/unshare --net --pid --fork --mount-proc --kill-child --
      /bin/bash "$script" isolate "$mode" "$uid" "$gid" "$runner_ns" "$scratch" "$runner_node"
    )
    if [[ $mode == fixtures ]]; then
      "${isolate[@]}" "$2" </proc/self/ns/net
      exit
    fi
    proof_dir=
    browsers=
    if [[ $mode == run ]]; then
      proof_dir=$2
      browsers=$3
      mkdir -m 700 "$proof_dir"
    fi
    mkfifo -m 600 "$scratch"/{checkpoint,approved}
    env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin LANG=C.UTF-8 timeout 150s /bin/bash "$script" observe "$scratch" "$runner_ns" "$uid" "$gid" "$mode" &
    observer=$!
    status=0
    "${isolate[@]}" "$browsers" "$proof_dir" </proc/self/ns/net || status=$?
    if ((status != 0)); then
      kill "$observer" 2>/dev/null || true
      wait "$observer" || true
      exit "$status"
    fi
    wait "$observer"
    ;;
  *) fail 'unknown namespace guard command' ;;
esac
