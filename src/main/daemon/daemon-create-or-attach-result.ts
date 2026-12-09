import type { TuiAgent } from '../../shared/tui-agent'
import type { ShellReadyState, TerminalSnapshot } from './types'
import type { AgentSessionClaimedSpawnResult } from '../../shared/agent-session-host-authority'
import type { PtyIncarnationId } from '../../shared/pty-incarnation'

export type DaemonCreateOrAttachResult = {
  isNew: boolean
  snapshot: TerminalSnapshot | null
  pid: number | null
  shellState: ShellReadyState
  historySeeded?: boolean
  historySeedShellPosition?: string
  launchAgent?: TuiAgent
  /** Undefined only when talking to a daemon predating WSL session context. */
  wslDistro?: string | null
  agentSessionEnsure?: AgentSessionClaimedSpawnResult
  incarnationId?: PtyIncarnationId
  /**
   * Whether the daemon process itself could read the requested cwd at spawn. Only the daemon's own
   * verdict counts: macOS TCC scopes folder access per process tree, so the app's view of the same
   * path proves nothing about the daemon's (#17696). Omitted by daemons predating this field.
   */
  cwdReadableByDaemon?: boolean
  /** The live child can no longer take input through its PTY; older daemons omit this field. */
  inputClosed?: true
}

export function getDaemonSessionResultMetadata(session: {
  launchAgent: TuiAgent | null
  historySeeded: boolean | undefined
  historySeedShellPosition?: string | undefined
  wslDistro: string | null
}): {
  launchAgent?: TuiAgent
  historySeeded?: boolean
  historySeedShellPosition?: string
  wslDistro: string | null
} {
  return {
    ...(session.launchAgent ? { launchAgent: session.launchAgent } : {}),
    ...(session.historySeeded !== undefined ? { historySeeded: session.historySeeded } : {}),
    ...(session.historySeedShellPosition
      ? { historySeedShellPosition: session.historySeedShellPosition }
      : {}),
    // Why: null authoritatively identifies a native session; omission is
    // reserved for older daemons that predate this wire field.
    wslDistro: session.wslDistro
  }
}
