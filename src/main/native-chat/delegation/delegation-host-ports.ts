// What delegations read of the chat host that owns the lead and its tasks.

import { agentSessionSpend } from '../../../shared/agent-session-spend'
import { observeStructuredSession } from '../../runtime/structured-worker-authority'
import { resolveStructuredSessionRecovery } from '../agent-session-wire/structured-agent-session-recovery-resolution'
import type { StructuredAgentSessionHost } from '../agent-session-wire/structured-agent-session-host'
import type { ConsultEngine } from '../consult/consult-runs'
import { hostTurnWorkspace } from '../turn-review/snapshots/host-turn-workspace'
import type { DelegationHostPorts } from './delegated-task-run'
import type { TaskCost } from './delegation-ledger'

const exited = (sessionId: string): boolean =>
  observeStructuredSession(sessionId).status === 'exited'

function costOf({
  micros,
  isKnown,
  isEstimated,
  isMissing
}: ReturnType<typeof agentSessionSpend>): TaskCost | null {
  return isMissing && !isKnown
    ? null
    : { micros, quality: isMissing ? 'partial' : isEstimated ? 'estimated' : 'reported' }
}

export function delegationHostPorts(
  host: StructuredAgentSessionHost,
  engine: ConsultEngine
): DelegationHostPorts {
  return {
    engine,
    journalDatabase: () => host.deps.journalDatabase,
    workspaceFolder: async (sessionId) =>
      (await hostTurnWorkspace(host.deps, sessionId))?.directory ?? null,
    // a new chat's record has no model until its first message pins one
    leadModel: async (sessionId) =>
      host.deps.store.getRecord(sessionId)?.options?.model ??
      ((await host.readOptions(sessionId)).current.model || null),
    sessionCost: async (sessionId) =>
      costOf(agentSessionSpend((await host.conversationJournal(sessionId)).snapshot().items)),
    hasExited: async (sessionId) => {
      const { store, probeOwner, logger } = host.deps
      if (!exited(sessionId) && probeOwner) {
        // ends the program of an earlier start of Quirky, if one is still there
        await resolveStructuredSessionRecovery(
          { store, probeRecord: probeOwner, now: Date.now },
          sessionId
        ).catch((error: unknown) =>
          logger.warn('the program of a delegated task could not be looked up', {
            scope: 'delegation',
            sessionId,
            error
          })
        )
      }
      return exited(sessionId)
    }
  }
}
