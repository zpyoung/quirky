import { setTimeout as delay } from 'node:timers/promises'
import {
  agentProviderSessionsEqual,
  type AgentProviderSessionMetadata
} from '../../../shared/agent-session-resume'
import { chatAssigneeSessionId, observeChatAssignee } from './chat-assignee'
import { isStructuredWorkerHandle } from '../../../shared/structured-worker-handle'
import { holdStructuredWorker, observeStructuredSession } from '../structured-worker-authority'
import type { QuirkyRuntimeService } from '../quirky-runtime'
import { resolveStructuredWorkerForDispatch } from '../rpc/methods/orchestration-structured-worker-lifecycle'
import type { LegacyWorkerRecoveryCandidate } from '../runtime-legacy-worker-terminal-recovery-types'
import {
  claimWorkerRestartResume,
  rebindRestartedWorker
} from './db/worker-dispatch/worker-restart-resume'
import { waitForWorkerAgentReady } from '../launched-agent-composer-readiness'
import { sendAgentTurn } from './send-agent-turn'
import { requireWorkerAuthority } from '../rpc/methods/orchestration/worker/worker-topology'
import { recordedWorkerLaunch } from '../rpc/methods/orchestration/worker/worker-launch-preferences'
import { createWorkerBriefWriteGuard } from '../launched-agent-write-guard'

/** Reconcile sessions a restart proved closed. An idle provider or unavailable host is not an exit. */
export async function reconcileRestartedChatWorkers(runtime: QuirkyRuntimeService): Promise<void> {
  const db = runtime.getOrchestrationDb()
  const candidates = db
    .listLegacyWorkerTerminalRecoveryRows()
    .filter(
      (row) =>
        row.assignee_handle &&
        (chatAssigneeSessionId(row.assignee_handle) ||
          isStructuredWorkerHandle(row.assignee_handle))
    )
  if (candidates.length === 0) {
    return
  }
  await runtime.ensureStructuredAgentSessionHost()
  for (const row of candidates) {
    const worker = db.getWorkerDispatch(row.dispatch_id)
    if (!worker?.runtime_epoch || worker.runtime_epoch === runtime.getRuntimeId()) {
      continue
    }
    const chat = chatAssigneeSessionId(row.assignee_handle)
    const identity = chat ? null : resolveStructuredWorkerForDispatch(db, row.dispatch_id)
    const lineage = identity ? holdStructuredWorker(identity, db) : null
    const exited = chat
      ? observeChatAssignee(chat, db).status === 'exited'
      : lineage?.kind === 'not-held' &&
        observeStructuredSession(lineage.running.sessionId).status === 'exited'
    if (!exited) {
      continue
    }
    db.reconcileMissingWorkerTerminal(
      row.dispatch_id,
      'The worker chat was closed before recovery.',
      {
        notify: (to, type) => runtime.notifyMessageArrived(to, type)
      }
    )
  }
}

/** Resume only after inventory proves that this exact process cannot still be running. */
export async function resumeProvenLostWorker(
  runtime: QuirkyRuntimeService,
  candidate: LegacyWorkerRecoveryCandidate,
  original: { agent: string; session: AgentProviderSessionMetadata; connectionId: string | null },
  launch: () => Promise<{ handle: string }>
): Promise<boolean> {
  const db = runtime.getOrchestrationDb()
  const { dispatchId, processIncarnation } = candidate
  const runtimeEpoch = runtime.getRuntimeId()
  const worker = db.getWorkerDispatch(dispatchId)
  const agent = worker && recordedWorkerLaunch(worker)?.agent
  if (
    !agent ||
    agent !== original.agent ||
    !claimWorkerRestartResume(db, dispatchId, processIncarnation, runtimeEpoch)
  ) {
    return false
  }
  let handle: string | undefined
  let bound = false
  try {
    const launchedAt = Date.now()
    const resumedHandle = (await launch()).handle
    handle = resumedHandle
    const authority = requireWorkerAuthority(runtime, resumedHandle)
    if (!authority.launchTokenHash) {
      return false
    }
    const readiness = await waitForWorkerAgentReady(runtime, handle, {
      agent,
      reusesTerminal: false,
      timeoutMs: 60_000
    })
    if (!readiness.satisfied || authority.processIncarnation === processIncarnation) {
      return false
    }
    const readIdentity = () => runtime.getExactWorkerProviderSession(resumedHandle, launchedAt)
    const sameConversation = (identity: ReturnType<typeof readIdentity>) =>
      identity !== null &&
      identity.agent === original.agent &&
      identity.connectionId === original.connectionId &&
      identity.processIncarnation === authority.processIncarnation &&
      (!original.session.transcriptPath ||
        identity.providerSession.transcriptPath === original.session.transcriptPath) &&
      agentProviderSessionsEqual(original.agent, original.session, identity.providerSession)
    // A ready agent can still be a fresh conversation after the provider refused the resume.
    let identity = readIdentity()
    const deadline = Date.now() + 1_000
    while (!identity && Date.now() < deadline) {
      await delay(50)
      identity = readIdentity()
    }
    if (!sameConversation(identity)) {
      return false
    }
    bound = rebindRestartedWorker(db, {
      dispatchId,
      runtimeEpoch,
      oldIncarnation: processIncarnation,
      handle,
      ...authority
    })
    if (!bound) {
      return false
    }
    const guard = createWorkerBriefWriteGuard(runtime, agent, true)
    try {
      await sendAgentTurn({
        kind: 'terminal',
        runtime,
        handle,
        beforeWrite: async (ptyId) => {
          await guard?.beforeWrite(ptyId)
          if (!sameConversation(readIdentity())) {
            throw new Error('worker_resume_identity_changed')
          }
        },
        turn: {
          purpose: 'dispatch-preamble',
          operationId: `worker-restart-${dispatchId}-${runtimeEpoch}`,
          body: `Quirky restored your previous worker conversation after a restart. Resume the current task on Dispatch ${dispatchId}; check your mailbox before continuing and report the outcome on that same Dispatch.`
        }
      })
    } finally {
      guard?.dispose()
    }
    runtime.notifyMessageArrived(`dispatch:${dispatchId}`, 'status')
    return true
  } catch (error) {
    console.warn('[orchestration] worker restart resume failed', dispatchId, error)
    // A rebound agent is still reachable: a failed continuation write is not proof it died.
    return bound
  } finally {
    if (handle && !bound) {
      await runtime.closeTerminal(handle).catch(() => undefined)
    }
  }
}
