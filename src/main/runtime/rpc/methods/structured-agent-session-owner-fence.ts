import type { AgentSessionRecord } from '../../../../shared/agent-session-record'
import type { AgentSessionMutationEnvelope } from '../../../../shared/agent-session-wire'
import { agentSessionRefusalError } from '../../../../shared/agent-session-wire-refusals'

/** Refuses an owner write issued against a runtime the chat has since replaced. */
export function refuseStaleOwnerFence(
  record: Pick<AgentSessionRecord, 'lease'>,
  envelope: Pick<AgentSessionMutationEnvelope, 'expectedRuntimeFence'>
): void {
  const currentFence = record.lease.runtimeFence
  if (envelope.expectedRuntimeFence !== currentFence) {
    throw agentSessionRefusalError(
      'agent_session_checkpoint_stale',
      { reason: 'fenceStale', currentFence },
      'The chat moved on since this was asked for. Try again.'
    )
  }
}
