// Gives an installed chat host its consult service, built on the runtime that can create a peer's
// session, read settings and know which harnesses this host can run.

import { randomUUID } from 'node:crypto'
import { consultExports } from '../../plugins/plugin-chat-registry'
import type { AgentSessionAgentAvailability } from '../../../shared/agent-session-agent-availability'
import type { AgentSessionMutationEnvelope } from '../../../shared/agent-session-wire'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../shared/agent-chat-permission-mode'
import {
  createStructuredAgentSessionOperationId,
  structuredAgentSessionPayloadFingerprint
} from '../../../shared/structured-agent-session-mutation'
import { getProfileUserDataPath } from '../../quirky-profiles/profile-storage-paths'
import type { QuirkyRuntimeService } from '../../runtime/quirky-runtime'
import { mintAgentSessionOperationId } from '../../runtime/orchestration/structured-pointer-operation-id'
import { sendAgentTurn } from '../../runtime/orchestration/send-agent-turn'
import { createStructuredAgentSessionForWorktree } from '../../runtime/rpc/methods/structured-agent-session-create'
import { closeStructuredAgentSessionChild } from '../../runtime/structured-agent-session-close'
import type { StructuredAgentSessionHost } from '../agent-session-wire/structured-agent-session-host'
import { structuredAgentSessionConversationFence } from '../agent-session-wire/structured-agent-session-provider-child'
import { getStructuredAgentSessionHost } from '../agent-session-wire/structured-agent-session-registry'
import type { ConsultHostPorts } from './consult-host-ports'
import { consultCallerKey } from './consult-model'
import { settleConsultsAfterRestart } from './consult-restart-reconcile'
import { createConsultService } from './consult-service'
import { createConsultSessionLifecycle } from './consult-session-lifecycle-hooks'
import { observedAgentCliVersion } from '../../agent-cli-observed-versions'

const wired = new WeakSet<StructuredAgentSessionHost>()

/** Installs the consult service on the runtime's chat host, once per host. */
export function installHostConsults(runtime: QuirkyRuntimeService): void {
  const host = getStructuredAgentSessionHost()
  if (!host || wired.has(host)) {
    return
  }
  wired.add(host)
  const service = createConsultService(consultHostPorts(runtime, host))
  host.consults = service
  host.consultLifecycle = createConsultSessionLifecycle(service)
  // after the leases settle, so the lead journals it revises admit this process's writes
  void host
    .reconcileRestartLeases()
    .then(() =>
      settleConsultsAfterRestart(service.engine, (lead) => service.debates.running(lead) !== null)
    )
    .catch((error: unknown) =>
      host.deps.logger.warn('consults could not be settled after a restart', {
        scope: 'consult',
        error
      })
    )
}

function consultHostPorts(
  runtime: QuirkyRuntimeService,
  host: StructuredAgentSessionHost
): ConsultHostPorts {
  const availability = new Map<string, AgentSessionAgentAvailability>()
  let watchingAvailability = false
  // On first use: subscribing starts the host's harness health checks.
  const readAvailability = (agent: string): AgentSessionAgentAvailability | null => {
    if (!watchingAvailability) {
      watchingAvailability = true
      runtime.subscribeStructuredAgentAvailability((agents) => {
        availability.clear()
        agents.forEach((each) => availability.set(each.agent, each))
      })
    }
    return availability.get(agent) ?? null
  }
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
    settings: () => runtime.requireStore().getSettings(),
    availability: readAvailability,
    harnessVersion: observedAgentCliVersion,
    createPeer: async ({ leadSessionId, workspaceId, peer, effort, peerOf }) => {
      const sessionId = randomUUID()
      const created = await createStructuredAgentSessionForWorktree({
        runtime,
        ensureHost: async () => host,
        caller: { callerKey: consultCallerKey(leadSessionId) },
        envelope: {
          sessionId,
          clientOperationId: mintAgentSessionOperationId(Date.now()),
          expectedRuntimeFence: null,
          // Empty on purpose: an at-rest create keys its ledger row by the create's intent.
          payloadFingerprint: ''
        },
        worktree: `id:${workspaceId}`,
        agent: peer.agent,
        activate: false,
        atRest: true,
        options: {
          model: peer.model,
          ...(effort ? { effort } : {}),
          [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: 'ask'
        },
        foundingSeed: { peerOf },
        publishTab: false
      })
      return created.ok
        ? { ok: true, sessionId: created.value.sessionId }
        : { ok: false, detail: created.refusal.message }
    },
    closePeerChild: async (sessionId) => {
      await closeStructuredAgentSessionChild(sessionId, { restoreTabOnUnprovenClose: false })
    },
    consultExports,
    stateDirectory: getProfileUserDataPath
  }
}
