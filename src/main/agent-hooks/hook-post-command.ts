import type { AgentHookSource } from '../../shared/agent-hook-relay'
import { QUIRKY_HOOK_RAW_JSON_TRANSPORT } from '../../shared/agent-hook-types'
import { AGENT_HOOK_METADATA_CACHE_DIR } from '../../shared/agent-hook-spool'

const PACK_HOOK_METADATA = `printf '%s\\037%s\\037%s\\037%s\\037%s\\037%s' "$QUIRKY_PANE_KEY" "$QUIRKY_TAB_ID" "$QUIRKY_AGENT_LAUNCH_TOKEN" "$QUIRKY_WORKTREE_ID" "$QUIRKY_AGENT_HOOK_ENV" "$QUIRKY_AGENT_HOOK_VERSION" | base64 | tr -d '\\n'`

/** Defines `quirky_hook_pack_metadata`, which reuses a pane's packed header while every input matches. */
export function buildPosixHookMetadataCacheLines(): string[] {
  return [
    'quirky_hook_pack_metadata() {',
    // Length prefixes keep different inputs from forming the same key.
    '  quirky_hook_meta_key="${#QUIRKY_PANE_KEY}:$QUIRKY_PANE_KEY ${#QUIRKY_TAB_ID}:$QUIRKY_TAB_ID ${#QUIRKY_AGENT_LAUNCH_TOKEN}:$QUIRKY_AGENT_LAUNCH_TOKEN ${#QUIRKY_WORKTREE_ID}:$QUIRKY_WORKTREE_ID ${#QUIRKY_AGENT_HOOK_ENV}:$QUIRKY_AGENT_HOOK_ENV ${#QUIRKY_AGENT_HOOK_VERSION}:$QUIRKY_AGENT_HOOK_VERSION"',
    '  quirky_hook_meta_file=',
    // A stale variable must not create state for an absent Quirky installation.
    '  if [ -r "${QUIRKY_AGENT_HOOK_ENDPOINT:-}" ]; then',
    '    quirky_hook_meta_id=$QUIRKY_PANE_KEY',
    '    while :; do case "$quirky_hook_meta_id" in *[/:]*) quirky_hook_meta_id="${quirky_hook_meta_id%%[/:]*}_${quirky_hook_meta_id#*[/:]}" ;; *) break ;; esac; done',
    `    quirky_hook_meta_file="\${QUIRKY_AGENT_HOOK_ENDPOINT%/*}/${AGENT_HOOK_METADATA_CACHE_DIR}/pane-$quirky_hook_meta_id"`,
    '    quirky_hook_meta_line=',
    '    IFS= read -r quirky_hook_meta_line 2>/dev/null < "$quirky_hook_meta_file"',
    '    quirky_hook_metadata=${quirky_hook_meta_line%% *}',
    '    [ -z "$quirky_hook_metadata" ] || [ "${quirky_hook_meta_line#* }" != "$quirky_hook_meta_key" ] || return 0',
    '  fi',
    `  quirky_hook_metadata=$(${PACK_HOOK_METADATA}) && [ -n "$quirky_hook_metadata" ] || return 1`,
    '  [ -n "$quirky_hook_meta_file" ] || return 0',
    '  [ -d "${quirky_hook_meta_file%/*}" ] || mkdir -m 700 "${quirky_hook_meta_file%/*}" 2>/dev/null || return 0',
    // Rename so a concurrent event never reads half a line; umask 077 because the line carries the launch token.
    `  (umask 077 && printf '%s %s\\n' "$quirky_hook_metadata" "$quirky_hook_meta_key" 2>/dev/null > "$quirky_hook_meta_file.$$") && mv -f "$quirky_hook_meta_file.$$" "$quirky_hook_meta_file" 2>/dev/null`,
    '  return 0',
    '}'
  ]
}

type PosixAgentHookPostOptions = {
  curlCommand?: string
  indent?: string
  /** Take the header from `buildPosixHookMetadataCacheLines` instead of packing it every event. */
  cachedMetadata?: boolean
}

export function buildPosixAgentHookPostCommand(
  source: AgentHookSource,
  options: PosixAgentHookPostOptions = {}
): string[] {
  const curlCommand = options.curlCommand ?? 'curl'
  const indent = options.indent ?? '  '
  const packMetadata = options.cachedMetadata
    ? ['  quirky_hook_pack_metadata && \\']
    : [
        `  quirky_hook_metadata=$(${PACK_HOOK_METADATA}) && \\`,
        '  [ -n "$quirky_hook_metadata" ] && \\'
      ]
  return [
    `if [ "\${QUIRKY_AGENT_HOOK_TRANSPORT:-}" = "${QUIRKY_HOOK_RAW_JSON_TRANSPORT}" ] && command -v base64 >/dev/null 2>&1 && command -v tr >/dev/null 2>&1; then`,
    ...packMetadata,
    `  printf '%s' "$payload" | ${curlCommand} -sS -X POST "http://127.0.0.1:\${QUIRKY_AGENT_HOOK_PORT}/hook/${source}" \\`,
    `  ${indent}--connect-timeout "\${connect_timeout:-0.5}" --max-time "\${max_time:-1.5}" \\`,
    `  ${indent}--noproxy "127.0.0.1" \\`,
    `  ${indent}-H "Content-Type: application/json" \\`,
    `  ${indent}-H "X-Quirky-Agent-Hook-Token: \${QUIRKY_AGENT_HOOK_TOKEN}" \\`,
    `  ${indent}-H "X-Quirky-Agent-Hook-Meta-Encoding: base64" \\`,
    `  ${indent}-H "X-Quirky-Agent-Hook-Meta: \${quirky_hook_metadata}" \\`,
    `  ${indent}-H "X-Quirky-Agent-Process: \${quirky_agent_process:-}" \\`,
    `  ${indent}--data-binary @-`,
    'else',
    `  printf '%s' "$payload" | ${curlCommand} -sS -X POST "http://127.0.0.1:\${QUIRKY_AGENT_HOOK_PORT}/hook/${source}" \\`,
    `  ${indent}--connect-timeout "\${connect_timeout:-0.5}" --max-time "\${max_time:-1.5}" \\`,
    `  ${indent}--noproxy "127.0.0.1" \\`,
    `  ${indent}-H "Content-Type: application/x-www-form-urlencoded" \\`,
    `  ${indent}-H "X-Quirky-Agent-Hook-Token: \${QUIRKY_AGENT_HOOK_TOKEN}" \\`,
    `  ${indent}--data-urlencode "paneKey=\${QUIRKY_PANE_KEY}" \\`,
    `  ${indent}--data-urlencode "tabId=\${QUIRKY_TAB_ID}" \\`,
    `  ${indent}--data-urlencode "launchToken=\${QUIRKY_AGENT_LAUNCH_TOKEN}" \\`,
    `  ${indent}--data-urlencode "worktreeId=\${QUIRKY_WORKTREE_ID}" \\`,
    `  ${indent}--data-urlencode "env=\${QUIRKY_AGENT_HOOK_ENV}" \\`,
    `  ${indent}--data-urlencode "version=\${QUIRKY_AGENT_HOOK_VERSION}" \\`,
    `  ${indent}--data-urlencode "agentProcess=\${quirky_agent_process:-}" \\`,
    `  ${indent}--data-urlencode "payload@-"`,
    'fi'
  ]
}
