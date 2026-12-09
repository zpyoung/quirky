import { createHash } from 'node:crypto'
import type { RuntimePtyWorktreeRecord } from '../../runtime-terminal-state-records'

const TERMINAL_AGENT_SESSION_ID = /^pty_agent_[a-f0-9]{64}$/

export function isTerminalAgentSessionId(id: string): boolean {
  return TERMINAL_AGENT_SESSION_ID.test(id)
}

/** A pane and even its shell can outlive the agent. Only a current launch gets an address. */
export function terminalAgentSessionId(
  pty:
    | Pick<
        RuntimePtyWorktreeRecord,
        'connected' | 'launchAgent' | 'launchToken' | 'incarnationId' | 'launchIncarnationId'
      >
    | undefined
): string | undefined {
  if (
    !pty?.connected ||
    !pty.launchAgent ||
    !pty.launchToken ||
    !pty.incarnationId ||
    pty.incarnationId !== pty.launchIncarnationId
  ) {
    return undefined
  }
  return `pty_agent_${createHash('sha256')
    .update(JSON.stringify([pty.incarnationId, pty.launchToken]))
    .digest('hex')}`
}
