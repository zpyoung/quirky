import { isTerminalScopeWrapper } from '../terminal-scopes-runtime'

function normalizeForegroundProcessName(processName: string | null | undefined): string | null {
  const trimmed = processName?.trim().replace(/^["']|["']$/g, '') ?? ''
  if (!trimmed || trimmed === 'xterm-256color') {
    return null
  }
  return trimmed.split(/[\\/]/).pop() || null
}

/**
 * node-pty's reported foreground name, normalized to a bare executable.
 * Falls back to the spawned shell when node-pty reports nothing useful.
 */
export function resolveFallbackForegroundProcess(
  processName: string | null | undefined,
  shellPath: string
): string | null {
  // Why: node-pty names Quirky's exact wrapper path while it execs the shell, and as its spawn file
  // once the foreground group's leader has exited (`true | claude`); both mean the shell.
  const normalized = normalizeForegroundProcessName(
    processName && isTerminalScopeWrapper(processName.trim()) ? shellPath : processName
  )
  return normalized
}
