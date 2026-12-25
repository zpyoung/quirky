import type { DelegatedWork } from '../../packages/plugin-sdk/child-tasks'
import { isLiveChildWork } from '../../shared/agent-status-child-work-liveness'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-registry'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { observeStructuredSession } from '../runtime/structured-worker-authority'

/** Facts the ordinary session states round off: what is unknown, and what is proven gone. */
export type PluginSessionEvidence = {
  /** False when the host has no status for this chat, which its `idle` state doesn't say. */
  chatObserved(sessionId: string): boolean
  chatExited(sessionId: string): boolean
  chatDelegated(sessionId: string): DelegatedWork[]
  /** For a terminal that is no longer listed. */
  terminalExited(handle: string): boolean
  terminalDelegated(paneKey: string): DelegatedWork[]
}

export function pluginSessionEvidence(runtime: QuirkyRuntimeService): PluginSessionEvidence {
  const summary = (sessionId: string) =>
    getStructuredAgentSessionHost()?.readStatusSummary(sessionId)
  return {
    chatObserved: (sessionId) => summary(sessionId) !== undefined,
    // A released lease alone isn't proof: its agent may have survived the stop.
    chatExited: (sessionId) => observeStructuredSession(sessionId).status === 'exited',
    chatDelegated: (sessionId) =>
      (summary(sessionId)?.children ?? [])
        .filter((child) => child.membership === 'live' && isLiveChildWork(child))
        .map(({ id, kind, state }) => ({ id, kind, state })),
    terminalExited(handle) {
      const ptyId = runtime.getTerminalPtyIdForHandle(handle)
      return ptyId !== null && runtime.getPtyLivenessVerdict(ptyId)?.status === 'exited'
    },
    terminalDelegated: (paneKey) =>
      runtime
        .getAgentStatusRowsForPane(paneKey)
        .flatMap(({ subagents = [] }) => subagents)
        .filter(({ state }) => isLiveChildWork({ kind: 'agent', state }))
        .map(({ id, state }) => ({ id, kind: 'agent', state }))
  }
}
