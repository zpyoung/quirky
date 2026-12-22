import {
  CLAUDE_STATUSLINE_MIN_POST_INTERVAL_SECONDS,
  CLAUDE_STATUSLINE_PATHNAME
} from '../../shared/claude-statusline-rate-limits'
import { getManagedCommand } from './hook-settings'

export function getManagedStatusLineCommand(scriptPath: string): string {
  return getManagedCommand(scriptPath)
}

// Why: Claude Code pipes `rate_limits` to the statusLine command on every turn; forwarding
// it gives Quirky live usage without spending the OAuth usage endpoint's tight budget.
// Emits no stdout so the in-terminal status line stays visually unchanged.
export function getManagedStatusLineScript(): string {
  return [
    '#!/bin/sh',
    // Why: this runs on every statusline tick; builtin capture avoids replacing curl churn with cat churn.
    'payload=',
    'while IFS= read -r quirky_statusline_line || [ -n "$quirky_statusline_line" ]; do',
    '  payload="${payload}${quirky_statusline_line}\n"',
    'done',
    'payload=${payload%?}',
    'if [ -z "$payload" ]; then',
    '  exit 0',
    'fi',
    // Why: a backgrounded session's statusline runs in a daemon worker that inherited the
    // dispatching pane's env, so QUIRKY_PANE_KEY names a pane it does not run in (#9236).
    // Placed after capture: POSIX hooks own stdin first, or the agent sees EPIPE (#8110).
    'if [ -n "$CLAUDE_JOB_DIR" ]; then',
    '  exit 0',
    'fi',
    // Why: rate_limits appears only for Claude.ai-subscriber sessions after the first API response; skip the post (and its curl spawn) otherwise.
    'case "$payload" in',
    '  *\'"rate_limits"\'*) ;;',
    '  *) exit 0 ;;',
    'esac',
    'if [ -n "$QUIRKY_AGENT_HOOK_ENDPOINT" ] && [ -r "$QUIRKY_AGENT_HOOK_ENDPOINT" ]; then',
    '  . "$QUIRKY_AGENT_HOOK_ENDPOINT" 2>/dev/null || :',
    'fi',
    'if [ -z "$QUIRKY_AGENT_HOOK_PORT" ] || [ -z "$QUIRKY_AGENT_HOOK_TOKEN" ] || [ -z "$QUIRKY_PANE_KEY" ]; then',
    '  exit 0',
    'fi',
    // Why: the stable leaf UUID avoids path-unsafe and overlong user-supplied tab ids.
    'quirky_statusline_pane_id=${QUIRKY_PANE_KEY##*:}',
    // Why: pre-migration numeric leaf ids were tab-local, so include a safe tab id to avoid cross-pane throttle collisions after upgrade.
    'case "$quirky_statusline_pane_id" in',
    "  ''|*[!0-9]*) ;;",
    '  *)',
    '    quirky_statusline_tab_id=${QUIRKY_PANE_KEY%:*}',
    '    case "$quirky_statusline_tab_id" in',
    "      ''|*[!A-Za-z0-9._-]*) ;;",
    '      *) quirky_statusline_pane_id="${quirky_statusline_tab_id}_${quirky_statusline_pane_id}" ;;',
    '    esac',
    '    ;;',
    'esac',
    'quirky_statusline_stamp="${TMPDIR:-/tmp}/quirky-claude-statusline-last-${quirky_statusline_pane_id}"',
    // Why: the payload clock keeps throttled ticks free of subprocesses; date is only a schema-drift fallback.
    'quirky_statusline_now=',
    'case "$payload" in',
    '  *\'"total_duration_ms"\'*)',
    '    quirky_statusline_duration=${payload#*\'"total_duration_ms"\'}',
    '    quirky_statusline_duration=${quirky_statusline_duration#*:}',
    '    quirky_statusline_duration=${quirky_statusline_duration#"${quirky_statusline_duration%%[![:space:]]*}"}',
    '    quirky_statusline_duration=${quirky_statusline_duration%%[!0-9]*}',
    '    case "$quirky_statusline_duration" in',
    '      0|[1-9]|[1-9][0-9]*)',
    '        if [ "${#quirky_statusline_duration}" -le 15 ]; then',
    '          quirky_statusline_now=$((quirky_statusline_duration / 1000))',
    '        fi',
    '        ;;',
    '    esac',
    '    ;;',
    'esac',
    'if [ -z "$quirky_statusline_now" ]; then',
    '  quirky_statusline_now=$(date +%s 2>/dev/null) || quirky_statusline_now=',
    'fi',
    // Why: leading zeros read as octal inside $(( )), and a bad constant (008) is FATAL in dash —
    // the script would die before rewriting the stamp, wedging the pane dark. Allow-list canonical
    // decimals so any malformed value fails open to posting instead.
    'case "$quirky_statusline_now" in 0|[1-9]|[1-9][0-9]*) ;; *) quirky_statusline_now= ;; esac',
    'if [ -n "$quirky_statusline_now" ] && [ -f "$quirky_statusline_stamp" ]; then',
    '  quirky_statusline_last=',
    '  IFS= read -r quirky_statusline_last <"$quirky_statusline_stamp" 2>/dev/null || :',
    '  case "$quirky_statusline_last" in 0|[1-9]|[1-9][0-9]*) ;; *) quirky_statusline_last= ;; esac',
    '  if [ "${#quirky_statusline_last}" -gt 15 ]; then quirky_statusline_last=; fi',
    '  if [ -n "$quirky_statusline_last" ]; then',
    '    quirky_statusline_elapsed=$((quirky_statusline_now - quirky_statusline_last))',
    `    if [ "$quirky_statusline_elapsed" -ge 0 ] && [ "$quirky_statusline_elapsed" -lt ${CLAUDE_STATUSLINE_MIN_POST_INTERVAL_SECONDS} ]; then`,
    '      exit 0',
    '    fi',
    '  fi',
    'fi',
    'if [ -n "$quirky_statusline_now" ]; then',
    '  printf \'%s\' "$quirky_statusline_now" >"$quirky_statusline_stamp" 2>/dev/null || :',
    'fi',
    `printf '%s' "$payload" | curl -sS -X POST "http://127.0.0.1:\${QUIRKY_AGENT_HOOK_PORT}${CLAUDE_STATUSLINE_PATHNAME}" \\`,
    '  --connect-timeout 0.5 --max-time 1.5 \\',
    '  -H "Content-Type: application/x-www-form-urlencoded" \\',
    '  -H "X-Quirky-Agent-Hook-Token: ${QUIRKY_AGENT_HOOK_TOKEN}" \\',
    '  --data-urlencode "paneKey=${QUIRKY_PANE_KEY}" \\',
    '  --data-urlencode "configDir=${CLAUDE_CONFIG_DIR}" \\',
    '  --data-urlencode "env=${QUIRKY_AGENT_HOOK_ENV}" \\',
    '  --data-urlencode "version=${QUIRKY_AGENT_HOOK_VERSION}" \\',
    '  --data-urlencode "payload@-" >/dev/null 2>&1 || true',
    'exit 0',
    ''
  ].join('\n')
}
