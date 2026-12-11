import type { TuiAgent } from '../../../../shared/tui-agent'
import type { CodexPaneAccountRecord } from '../../../codex/codex-pane-account-registry-types'
import type { RuntimePtyWorktreeRecord } from '../../runtime-terminal-state-records'
import { terminalAgentSessionId } from './terminal-agent-session-id'

/** What a client saw when it asked to restart a pane under another account. */
export type TerminalAccountRestartReceipt = {
  /** The host's `pty_agent_*` address for the launch the client saw. */
  sessionId: string
  paneKey: string
  launchAgent: TuiAgent
  /** The lane and account the pane launched under, as the host reported them. */
  selectionKey: string
  accountId: string | null
}

export type TerminalAccountRestartRefusal =
  | 'pane-not-live'
  | 'no-launch-identity'
  | 'pane-mismatch'
  | 'launch-replaced'
  | 'agent-mismatch'
  | 'unsupported-provider'
  | 'no-account-proof'
  | 'account-mismatch'

export type TerminalAccountRestartPreflight =
  | { ok: true; sessionId: string; accountId: string | null }
  | { ok: false; refusal: TerminalAccountRestartRefusal }

type PreflightPty = Pick<
  RuntimePtyWorktreeRecord,
  'connected' | 'paneKey' | 'launchAgent' | 'launchToken' | 'incarnationId' | 'launchIncarnationId'
>

/**
 * Read-only check that a restart receipt still names the live pane, the launch the host verified
 * there, and the account the host recorded for it. Never restarts, switches or writes anything.
 *
 * Only Codex has a host-recorded launch account today. Every other provider, and a Codex record
 * written before route provenance existed, is refused rather than inferred from the current
 * selection, because the host cannot show which credential that process was started with.
 */
export function preflightTerminalAccountRestart(input: {
  receipt: TerminalAccountRestartReceipt
  pty: PreflightPty | undefined
  recordedCodexAccount: CodexPaneAccountRecord | null
}): TerminalAccountRestartPreflight {
  const { receipt, pty } = input
  if (!pty?.connected) {
    return refuse('pane-not-live')
  }
  const sessionId = terminalAgentSessionId(pty)
  if (!sessionId) {
    return refuse('no-launch-identity')
  }
  if (pty.paneKey !== receipt.paneKey) {
    return refuse('pane-mismatch')
  }
  if (sessionId !== receipt.sessionId) {
    return refuse('launch-replaced')
  }
  if (pty.launchAgent !== receipt.launchAgent) {
    return refuse('agent-mismatch')
  }
  if (pty.launchAgent !== 'codex') {
    return refuse('unsupported-provider')
  }
  const recorded = input.recordedCodexAccount
  if (!recorded?.homeRoute) {
    return refuse('no-account-proof')
  }
  if (recorded.selectionKey !== receipt.selectionKey || recorded.accountId !== receipt.accountId) {
    return refuse('account-mismatch')
  }
  return { ok: true, sessionId, accountId: recorded.accountId }
}

function refuse(refusal: TerminalAccountRestartRefusal): TerminalAccountRestartPreflight {
  return { ok: false, refusal }
}
