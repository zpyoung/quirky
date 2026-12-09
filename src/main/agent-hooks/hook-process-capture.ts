/** Capture before Quirky inserts its managed-script shell. */
export const CLAUDE_HOOK_PARENT_CAPTURE =
  'QUIRKY_HOOK_AGENT_PID="${PPID:-}"; export QUIRKY_HOOK_AGENT_PID; '

// Uncached, as no builtin tells a reused PID from its old process: Linux reads /proc, macOS runs only ps.
export function buildHookProcessCapture(): string[] {
  return [
    'quirky_agent_process=',
    // Field 20 after the command name is the start time in clock ticks since boot.
    'quirky_agent_start_ticks() { quirky_agent_start=${20-}; }',
    // Why: skip the process reads for Claude sessions outside an Quirky pane.
    '[ -z "${QUIRKY_PANE_KEY:-}" ] || case "${QUIRKY_HOOK_AGENT_PID:-}" in ""|*[!0-9]*) ;; *)',
    '  if [ -r "/proc/$QUIRKY_HOOK_AGENT_PID/stat" ]; then',
    '    quirky_agent_stat= quirky_agent_line= quirky_agent_boot= quirky_agent_start=',
    // Read to EOF: a command name may contain a newline, and the strip below takes the last ") ".
    '    while IFS= read -r quirky_agent_line || [ -n "$quirky_agent_line" ]; do quirky_agent_stat="$quirky_agent_stat$quirky_agent_line "; quirky_agent_line=; done 2>/dev/null < "/proc/$QUIRKY_HOOK_AGENT_PID/stat"',
    '    IFS= read -r quirky_agent_boot 2>/dev/null < /proc/sys/kernel/random/boot_id',
    '    quirky_agent_start_ticks ${quirky_agent_stat##*) }',
    '    case "$quirky_agent_start" in ""|*[!0-9]*) ;; *)',
    '      [ -z "$quirky_agent_boot" ] || quirky_agent_process="{\\"pid\\":$QUIRKY_HOOK_AGENT_PID,\\"platform\\":\\"linux\\",\\"startTime\\":\\"$quirky_agent_boot:$quirky_agent_start\\"}" ;; esac',
    // Bash sets OSTYPE on macOS; other shells still ask uname.
    '  elif case "${OSTYPE-}" in darwin*) ;; *) [ "$(uname -s 2>/dev/null)" = Darwin ] ;; esac; then',
    // Why: lstart is local time; the host probe pins the same zone so the strings compare.
    '    quirky_agent_start=$(TZ=UTC0 LC_ALL=C exec /bin/ps -p "$QUIRKY_HOOK_AGENT_PID" -o lstart= 2>/dev/null)',
    '    quirky_agent_start=${quirky_agent_start#"${quirky_agent_start%%[! ]*}"}',
    '    quirky_agent_start=${quirky_agent_start%"${quirky_agent_start##*[! ]}"}',
    '    [ -z "$quirky_agent_start" ] || quirky_agent_process="{\\"pid\\":$QUIRKY_HOOK_AGENT_PID,\\"platform\\":\\"darwin\\",\\"startTime\\":\\"$quirky_agent_start\\"}"',
    '  fi ;;',
    'esac'
  ]
}
