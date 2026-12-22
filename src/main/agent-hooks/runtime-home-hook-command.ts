import { CLAUDE_HOOK_PARENT_CAPTURE } from './hook-process-capture'
import { POSIX_QUIRKY_PANE_GUARD } from './posix-hook-command'
import { POSIX_HOOK_STDIN_DRAIN_COMMAND } from './hook-stdin-contract'

const MANAGED_SCRIPT_BASE_NAME = /^[A-Za-z0-9_-]+$/

function assertManagedScriptBaseName(scriptBaseName: string): void {
  if (!MANAGED_SCRIPT_BASE_NAME.test(scriptBaseName)) {
    throw new Error(`Invalid managed script base name: ${scriptBaseName}`)
  }
}

// Why: default-form every var — a static hook precheck (Grok) rejects the whole command on a bare
// reference it cannot resolve.
function buildGuardedInvocation(
  scriptBaseName: string,
  missingScriptFallback: string,
  options: { requirePane?: boolean } = {}
): string {
  const posixScript = `"\${HOME-}/.quirky/agent-hooks/${scriptBaseName}.sh"`
  const paneGuard = options.requirePane ? `${POSIX_QUIRKY_PANE_GUARD} && ` : ''
  const parentCapture =
    scriptBaseName === 'claude-hook' || scriptBaseName === 'openclaude-hook'
      ? CLAUDE_HOOK_PARENT_CAPTURE
      : ''
  return `if ${paneGuard}[ -n "\${HOME-}" ] && [ -f ${posixScript} ] && [ -r ${posixScript} ] && [ -x ${posixScript} ]; then ${parentCapture}/bin/sh ${posixScript}; else ${missingScriptFallback}; fi`
}

/** wrapRuntimeHomeHookCommand without the pane guard. Claude echoes this command after /compact and the event is rare, so it stays short and unguarded. */
export function wrapRuntimeHomePosixHookCommand(scriptBaseName: string): string {
  assertManagedScriptBaseName(scriptBaseName)
  return buildGuardedInvocation(scriptBaseName, POSIX_HOOK_STDIN_DRAIN_COMMAND)
}

export function wrapRuntimeHomeHookCommand(
  scriptBaseName: string,
  options: { neutralJsonWhenMissing?: boolean } = {}
): string {
  assertManagedScriptBaseName(scriptBaseName)
  const drain = POSIX_HOOK_STDIN_DRAIN_COMMAND
  // Why drain first: callers close the pipe, so capture-first is safe and a mid-write exit stays
  // visible as EPIPE (#8110).
  const missingScriptFallback = options.neutralJsonWhenMissing ? `${drain}; printf '{}\\n'` : drain
  return buildGuardedInvocation(scriptBaseName, missingScriptFallback, { requirePane: true })
}
