import { buildHookProcessCapture } from '../agent-hooks/hook-process-capture'
/** The managed Claude-compatible hook script, built for local, POSIX-remote and Windows targets.
 *  Split from hook-service.ts so the service owns install/status and this owns script text,
 *  mirroring the same split under src/main/cursor/. */
import type { AgentHookSource } from '../../shared/agent-hook-relay'
import { buildWindowsAgentHookCurlPostCommand } from '../agent-hooks/installer-utils'
import {
  buildPosixAgentHookPostCommand,
  buildPosixHookMetadataCacheLines
} from '../agent-hooks/hook-post-command'
import {
  buildPosixGrokReplayGuardLines,
  buildWindowsGrokReplayGuardLines
} from '../agent-hooks/grok-replay-guard'
import {
  WINDOWS_HOOK_STDIN_DRAIN_LABEL,
  buildPosixHookPayloadCapture,
  buildPosixHookSpoolLines,
  buildWindowsHookEnvironmentGuardLines,
  buildWindowsHookStdinDrainEpilogue,
  POSIX_HOOK_STDIN_EXEC
} from '../agent-hooks/hook-stdin-contract'
import { QUIRKY_HOOK_RAW_JSON_TRANSPORT } from '../../shared/agent-hook-types'
import {
  CLAUDE_PERMISSION_CURL_TIMEOUT_SECONDS,
  CLAUDE_PERMISSION_HOOK_HEADER,
  CLAUDE_PERMISSION_HOOK_VERSION,
  CLAUDE_PERMISSION_PREFLIGHT_PATH,
  claudePermissionReply
} from '../agent-hooks/server/claude-permission-hook-hold'

// Why: a backgrounded session runs in a daemon worker that inherited the dispatching
// pane's env, so QUIRKY_PANE_KEY names a pane this session does not run in (#9236).
// Why exit, not the drain label: the drain parks in more.com and a worker is outside
// an Quirky pane — the abandoned-stdin hang #11549 guards against.
export const WINDOWS_CLAUDE_BACKGROUND_JOB_GUARD = 'if not "%CLAUDE_JOB_DIR%"=="" exit /b 0'

export function getManagedScript(
  target: 'local' | 'posix' = 'local',
  options: {
    source?: AgentHookSource
    skipWhenDevinImportsClaude?: boolean
    skipWhenGrokImportsClaude?: boolean
    permissionDecision?: boolean
  } = {}
): string {
  const source = options.source ?? 'claude'
  if (target === 'local' && process.platform === 'win32') {
    return [
      '@echo off',
      'setlocal',
      // Why: Claude-compatible permission hooks fail closed on empty stdout (#14818).
      'echo {}',
      // Why: refresh endpoint coordinates for PTYs surviving an Quirky restart.
      'if defined QUIRKY_AGENT_HOOK_ENDPOINT if exist "%QUIRKY_AGENT_HOOK_ENDPOINT%" call "%QUIRKY_AGENT_HOOK_ENDPOINT%" 2>nul',
      // Why (#11549): the env guards must outrank the Devin skip — the Devin skip parks in more.com,
      // and outside an Quirky pane the caller can abandon stdin, so more.com never returns.
      ...buildWindowsHookEnvironmentGuardLines(),
      WINDOWS_CLAUDE_BACKGROUND_JOB_GUARD,
      ...(options.skipWhenGrokImportsClaude ? buildWindowsGrokReplayGuardLines() : []),
      ...(options.skipWhenDevinImportsClaude
        ? [
            // Why: Devin imports .claude hooks by default; skip Quirky's managed hook there so status posts stay attributed to Devin.
            `if not "%DEVIN_PROJECT_DIR%"=="" goto :${WINDOWS_HOOK_STDIN_DRAIN_LABEL}`
          ]
        : []),
      // Why: use curl.exe to avoid an extra PowerShell startup per hook.
      buildWindowsAgentHookCurlPostCommand(source),
      'exit /b 0',
      ...buildWindowsHookStdinDrainEpilogue(),
      ''
    ].join('\r\n')
  }

  const decisionHook = options.permissionDecision === true
  const post = buildPosixAgentHookPostCommand(source, { cachedMetadata: true })
  const decisionPost = decisionHook
    ? buildPosixAgentHookPostCommand(source, {
        cachedMetadata: true,
        curlCommand: '/usr/bin/curl -q'
      }).map((line) =>
        line.includes('-H "Content-Type: application/json"')
          ? `${line}\n    -H "${CLAUDE_PERMISSION_HOOK_HEADER}: ${CLAUDE_PERMISSION_HOOK_VERSION}" \\`
          : line
      )
    : []
  return [
    '#!/bin/sh',
    // Why: Claude-compatible permission hooks fail closed on empty stdout (#14818).
    ...(decisionHook
      ? ["quirky_permission_reply='{}'", 'trap \'printf "%s\\n" "$quirky_permission_reply"\' EXIT']
      : ['printf "{}\\n"']),
    ...buildPosixHookPayloadCapture('exit', POSIX_HOOK_STDIN_EXEC),
    ...(options.skipWhenGrokImportsClaude ? buildPosixGrokReplayGuardLines() : []),
    ...buildPosixHookSpoolLines(source),
    ...(options.skipWhenDevinImportsClaude
      ? [
          // Why: Devin imports .claude hooks by default; skip Quirky's managed hook there so status posts stay attributed to Devin.
          'if [ -n "$DEVIN_PROJECT_DIR" ]; then',
          '  exit 0',
          'fi'
        ]
      : []),
    // Why: a backgrounded session runs in a daemon worker that inherited the dispatching
    // pane's env, so QUIRKY_PANE_KEY names a pane this session does not run in (#9236).
    'if [ -n "$CLAUDE_JOB_DIR" ]; then',
    '  exit 0',
    'fi',
    ...(source === 'claude' ? buildHookProcessCapture() : []),
    // Why: refresh endpoint coordinates for PTYs surviving an Quirky restart.
    // Why: suppress parse errors so they neither leak nor trip outer set -e.
    'if [ -n "$QUIRKY_AGENT_HOOK_ENDPOINT" ] && [ -r "$QUIRKY_AGENT_HOOK_ENDPOINT" ]; then',
    '  unset QUIRKY_AGENT_HOOK_TRANSPORT',
    '  . "$QUIRKY_AGENT_HOOK_ENDPOINT" 2>/dev/null || :',
    'fi',
    'if [ -z "$QUIRKY_AGENT_HOOK_PORT" ] || [ -z "$QUIRKY_AGENT_HOOK_TOKEN" ] || [ -z "$QUIRKY_PANE_KEY" ]; then',
    '  spool_hook_event',
    '  exit 0',
    'fi',
    ...buildPosixHookMetadataCacheLines(),
    ...(decisionHook
      ? [
          `if [ -r "\${QUIRKY_AGENT_HOOK_ENDPOINT:-}" ] && [ "\${QUIRKY_AGENT_HOOK_TRANSPORT:-}" = "${QUIRKY_HOOK_RAW_JSON_TRANSPORT}" ] && [ -n "\${quirky_agent_process:-}" ] && [ -n "\${QUIRKY_AGENT_LAUNCH_TOKEN:-}" ] && \\`,
          `  /usr/bin/curl -q -fsS --connect-timeout 0.5 --max-time 0.5 --noproxy 127.0.0.1 -X POST -H "X-Quirky-Agent-Hook-Token: \${QUIRKY_AGENT_HOOK_TOKEN}" "http://127.0.0.1:\${QUIRKY_AGENT_HOOK_PORT}${CLAUDE_PERMISSION_PREFLIGHT_PATH}" >/dev/null 2>&1; then`,
          `  max_time=${CLAUDE_PERMISSION_CURL_TIMEOUT_SECONDS}`,
          '  if reply=$(',
          ...decisionPost.map((line) => `    ${line}`),
          '  ); then',
          '    case "$reply" in',
          `      '${claudePermissionReply('allow')}'|'${claudePermissionReply('deny')}') quirky_permission_reply=$reply ;;`,
          '    esac',
          '  fi 2>/dev/null',
          'fi'
        ]
      : post.map((line, index, lines) =>
          index === lines.length - 1 ? `${line} >/dev/null 2>&1 || spool_hook_event` : line
        )),
    'exit 0',
    ''
  ].join('\n')
}
