import { chatAssigneeSessionId, observeChatAssignee } from './chat-assignee'
import { isStructuredWorkerHandle } from '../../../shared/structured-worker-handle'
import { isTuiAgent } from '../../../shared/tui-agent-config'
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
  launch: () => Promise<{ handle: string }>
): Promise<boolean> {
  const db = runtime.getOrchestrationDb()
  const { dispatchId, processIncarnation } = candidate
  const runtimeEpoch = runtime.getRuntimeId()
  const worker = db.getWorkerDispatch(dispatchId)
  const agent = worker && recordedWorkerLaunch(worker)?.agent
  if (
    !isTuiAgent(agent) ||
    !claimWorkerRestartResume(db, dispatchId, processIncarnation, runtimeEpoch)
  ) {
    return false
  }
  let handle: string | undefined
  let bound = false
  try {
    handle = (await launch()).handle
    const authority = requireWorkerAuthority(runtime, handle)
    const readiness = await waitForWorkerAgentReady(runtime, handle, {
      agent,
      reusesTerminal: false,
      timeoutMs: 60_000
    })
    if (!readiness.satisfied || authority.processIncarnation === processIncarnation) {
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
        ...(guard ? { beforeWrite: guard.beforeWrite } : {}),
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
