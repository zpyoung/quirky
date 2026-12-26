// Puts the consult service, and the delegations that run on it, on a chat host.

import { randomUUID } from 'node:crypto'
import type { AgentSessionMutationEnvelope } from '../../../shared/agent-session-wire'
import {
  createStructuredAgentSessionOperationId,
  structuredAgentSessionPayloadFingerprint
} from '../../../shared/structured-agent-session-mutation'
import { sendAgentTurn } from '../../runtime/orchestration/send-agent-turn'
import type { StructuredAgentSessionHost } from '../agent-session-wire/structured-agent-session-host'
import { structuredAgentSessionConversationFence } from '../agent-session-wire/structured-agent-session-provider-child'
import { closeStructuredAgentSessionChild } from '../../runtime/structured-agent-session-close'
import { delegationHostPorts } from '../delegation/delegation-host-ports'
import { HostDelegations } from '../delegation/host-delegations'
import type { ConsultHostPorts } from './consult-host-ports'
import { consultCallerKey } from './consult-model'
import { settleConsultsAfterRestart } from './consult-restart-reconcile'
import { createConsultService } from './consult-service'
import { createConsultSessionLifecycle } from './consult-session-lifecycle-hooks'

/** What only the runtime around the host can do. */
export type ConsultRuntimePorts = Pick<
  ConsultHostPorts,
  | 'settings'
  | 'availability'
  | 'harnessVersion'
  | 'createPeer'
  | 'consultExports'
  | 'stateDirectory'
>

/** Settles once what an earlier start left behind is put in order. */
export function installConsultsOn(
  host: StructuredAgentSessionHost,
  runtime: ConsultRuntimePorts
): Promise<void> {
  const service = createConsultService({ ...chatHostPorts(host), ...runtime })
  host.consults = service
  const delegations = new HostDelegations(
    delegationHostPorts(host, service.engine, runtime.settings)
  )
  host.consultLifecycle = delegations.lifecycle(createConsultSessionLifecycle(service))
  // after the leases settle, so the lead journals it revises admit this process's writes
  return host
    .reconcileRestartLeases()
    .then(() =>
      settleConsultsAfterRestart(service.engine, (lead) => service.debates.running(lead) !== null)
    )
    .then(() => delegations.settleAfterRestart())
    .catch((error: unknown) =>
      host.deps.logger.warn('consults could not be settled after a restart', {
        scope: 'consult',
        error
      })
    )
}

function chatHostPorts(
  host: StructuredAgentSessionHost
): Omit<ConsultHostPorts, keyof ConsultRuntimePorts> {
  const { store, logger } = host.deps
  const fence = (sessionId: string): number =>
    structuredAgentSessionConversationFence(store, sessionId)
  const consultCaller = (sessionId: string): { callerKey: string } => ({
    callerKey: consultCallerKey(store.getRecord(sessionId)?.peerOf?.leadSessionId ?? sessionId)
  })
  const mutationEnvelope = (
    method: string,
    sessionId: string,
    fields: Record<string, string>
  ): AgentSessionMutationEnvelope => ({
    sessionId,
    clientOperationId: createStructuredAgentSessionOperationId(randomUUID, Date.now()),
    expectedRuntimeFence: fence(sessionId),
    payloadFingerprint: structuredAgentSessionPayloadFingerprint({ method, sessionId, fields })
  })
  return {
    now: Date.now,
    randomId: randomUUID,
    logger,
    store: {
      getRecord: (sessionId) => store.getRecord(sessionId),
      listRecords: () => store.listRecords(),
      updatePeerOf: async (sessionId, update) => {
        // the store's generic record rewrite; nothing handoff-specific runs in it
        await store.transitionHandoff(sessionId, (record) =>
          record.peerOf ? { ...record, peerOf: update(record.peerOf) } : record
        )
        host.publishRecordNotes(sessionId)
      },
      updateDebate: async (sessionId, debate) => {
        await store.transitionHandoff(sessionId, (record) => {
          const { debate: _previous, ...rest } = record
          return debate ? { ...rest, debate } : rest
        })
      }
    },
    journal: (sessionId) => host.conversationJournal(sessionId),
    fence,
    turns: {
      sendTurn: (send) => sendAgentTurn({ kind: 'structured-session', host, ...send }),
      subscribe: (input) => host.subscribe(input),
      subscribeTurnCompletions: (subscriber) => host.subscribeTurnCompletions(subscriber),
      journalSnapshot: (sessionId) => host.journalSnapshot(sessionId),
      cancelTurn: async (sessionId, turnId) => {
        await host.cancel(consultCaller(sessionId), {
          envelope: mutationEnvelope('agentSession.cancel', sessionId, { turnId }),
          turnId
        })
      },
      queuedCardState: async (sessionId, messageId) =>
        (await host.conversationJournal(sessionId)).queuedMessages.get(messageId)?.state ?? null,
      withdrawQueuedCard: async (sessionId, messageId) => {
        await host.queuedMessageDelete(consultCaller(sessionId), {
          envelope: mutationEnvelope('agentSession.queuedMessageDelete', sessionId, { messageId }),
          messageId
        })
      },
      fence: (sessionId) => store.getRecord(sessionId)?.lease.runtimeFence ?? null
    },
    isWorking: (sessionId) => host.isWorking(sessionId),
    ...(host.deps.chatPayer ? { payer: host.deps.chatPayer } : {}),
    closePeerChild: async (sessionId) => {
      await closeStructuredAgentSessionChild(sessionId, { restoreTabOnUnprovenClose: false })
    }
  }
}
