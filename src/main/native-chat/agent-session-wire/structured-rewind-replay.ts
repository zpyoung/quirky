import type {
  AgentSessionRewindParams,
  AgentSessionRewindRecord,
  AgentSessionRewindResult
} from '../../../shared/agent-session-rewind'
import type { AgentSessionOperationOutcome } from '../../../shared/agent-session-operation-ledger'
import type { AgentSessionMutationResult } from '../../../shared/agent-session-wire'
import type { StructuredAgentSessionCaller } from './structured-agent-session-host-types'
import type { StructuredAgentSessionMutationContext } from './structured-agent-session-mutation-context'
import type { AgentSessionTurnContext } from './structured-agent-session-turns'

export function completedStructuredRewind(
  prior: AgentSessionRewindRecord | undefined,
  callerKey: string,
  operationId: string
): AgentSessionRewindResult | null {
  return prior?.operationId === operationId &&
    prior.callerKey === callerKey &&
    prior.phase === 'completed' &&
    prior.epoch
    ? {
        itemId: prior.itemId,
        epoch: prior.epoch,
        ...(prior.sequence !== undefined ? { sequence: prior.sequence } : {}),
        ...(prior.filesRestored !== undefined ? { filesRestored: prior.filesRestored } : {})
      }
    : null
}

/** What a rewind records for its operation id and answers a replay with. */
export function rewindOutcomes(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  params: AgentSessionRewindParams
) {
  const { sessionId, clientOperationId } = params.envelope
  return {
    settledOutcome: (rewind: AgentSessionRewindResult): AgentSessionOperationOutcome => ({
      status: 'succeeded',
      sessionId,
      rewind
    }),
    replay: (
      _ctx: AgentSessionTurnContext,
      outcome: AgentSessionOperationOutcome
    ): AgentSessionRewindResult | null =>
      outcome.status === 'succeeded' && outcome.rewind
        ? outcome.rewind
        : completedStructuredRewind(
            context.deps.store.getRecord(sessionId)?.rewind,
            caller.callerKey,
            clientOperationId
          )
  }
}

export function rewindResultAtCurrentPosition(
  context: StructuredAgentSessionMutationContext,
  sessionId: string,
  result: AgentSessionMutationResult<AgentSessionRewindResult>
): AgentSessionMutationResult<AgentSessionRewindResult> {
  return result.ok
    ? {
        ...result,
        fence: context.deps.store.getRecord(sessionId)!.lease.runtimeFence,
        cursor: context.sessions.get(sessionId)!.journal.cursor()
      }
    : result
}
