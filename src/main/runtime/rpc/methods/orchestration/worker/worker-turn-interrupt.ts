import { mintAgentSessionOperationId } from '../../../../orchestration/structured-pointer-operation-id'
import { computeAgentSessionPayloadFingerprint } from '../../../../../../shared/agent-session-mutation-envelope'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/structured-agent-session-registry'
import { createLaunchedAgentWriteGuard } from '../../../../launched-agent-write-guard'
import { chatAssigneeSessionId, observeChatAssignee } from '../../../../orchestration/chat-assignee'
import { structuredPointerCallerKey } from '../../../../orchestration/structured-mailbox-pointer-host'
import type { QuirkyRuntimeService } from '../../../../quirky-runtime'
import { holdStructuredWorker } from '../../../../structured-worker-authority'
import { resolveStructuredWorkerForDispatch } from '../../orchestration-structured-worker-lifecycle'
import { inspectWorkerTerminal } from './worker-observation'
import { recordedWorkerLaunch } from './worker-launch-preferences'

export type SendInterruptStatus = 'stop requested' | 'stopped current turn' | 'stop unavailable'

type InterruptRequest = {
  runtime: QuirkyRuntimeService
  dispatchId: string
  nudge: () => void
}

const interrupts = new WeakMap<QuirkyRuntimeService, Map<string, Promise<void>>>()

export function interruptWorkerTurnAndNudge(args: InterruptRequest): SendInterruptStatus {
  const { runtime, dispatchId, nudge } = args
  const db = runtime.getOrchestrationDb()
  const dispatch = db.getDispatchContextById(dispatchId)
  if (
    dispatch?.status !== 'dispatched' ||
    !dispatch.assignee_handle ||
    db.getFederatedDispatch(dispatchId)
  ) {
    nudge()
    return 'stop unavailable'
  }
  let active = interrupts.get(runtime)
  if (!active) {
    active = new Map()
    interrupts.set(runtime, active)
  }
  if (!active.has(dispatchId)) {
    const operation = stopCurrentWorkerTurn(runtime, dispatchId, dispatch.assignee_handle)
      .catch(() => undefined)
      .finally(() => {
        active.delete(dispatchId)
        nudge()
      })
    active.set(dispatchId, operation)
  }
  return 'stop requested'
}

async function stopCurrentWorkerTurn(
  runtime: QuirkyRuntimeService,
  dispatchId: string,
  assignee: string
): Promise<void> {
  const db = runtime.getOrchestrationDb()
  const chat = chatAssigneeSessionId(assignee)
  const structured = resolveStructuredWorkerForDispatch(db, dispatchId)
  if (chat || structured) {
    const host = getStructuredAgentSessionHost()
    const observed = chat ? observeChatAssignee(chat, db) : null
    const hold = structured ? holdStructuredWorker(structured, db) : null
    const sessionId =
      observed?.status === 'live'
        ? observed.session.sessionId
        : hold?.kind === 'held'
          ? hold.running.sessionId
          : null
    if (!host || !sessionId) {
      return
    }
    const record = host.deps.store.getRecord(sessionId)
    const work = host.currentWork(sessionId)
    const turnId = work?.activeTurnId()
    if (!record || !work?.working() || !turnId || !['claude', 'codex'].includes(record.provider)) {
      return
    }
    await host.cancel(
      { callerKey: structuredPointerCallerKey(dispatchId) },
      {
        envelope: {
          sessionId,
          expectedRuntimeFence: record.lease.runtimeFence,
          clientOperationId: mintAgentSessionOperationId(Date.now()),
          payloadFingerprint: computeAgentSessionPayloadFingerprint({
            method: 'agentSession.cancel',
            sessionId,
            fields: { turnId }
          })
        },
        turnId
      }
    )
    return
  }

  const worker = db.getWorkerDispatch(dispatchId)
  const agent = worker && recordedWorkerLaunch(worker)?.agent
  if (agent !== 'claude' && agent !== 'codex') {
    return
  }
  const observed = await inspectWorkerTerminal(runtime, db, dispatchId)
  const handle = observed.terminalHandle
  if (!observed.exact || observed.status !== 'live' || !handle) {
    return
  }
  const status = await runtime.getTerminalAgentStatus(handle)
  if (!status.isRunningAgent || status.status !== 'working') {
    return
  }
  const guard = createLaunchedAgentWriteGuard(runtime, agent)
  try {
    const stopped = await runtime.sendTerminal(
      handle,
      { text: '\x1b' },
      {
        inputKind: 'orchestration',
        requireWriteSettlement: true,
        beforeWrite: async (ptyId) => {
          await guard.beforeWrite(ptyId)
          if (
            db.getDispatchContextById(dispatchId)?.status !== 'dispatched' ||
            !db.isDispatchProcessCurrent({
              dispatchId,
              paneKey: runtime.getTerminalPaneKey(handle),
              processIncarnation: runtime.getTerminalProcessIncarnation(handle)
            })
          ) {
            throw new Error('The worker changed before the interrupt could be sent.')
          }
        }
      }
    )
    if (stopped.accepted) {
      await runtime.waitForTerminal(handle, { condition: 'tui-idle', timeoutMs: 5_000 })
    }
  } finally {
    guard.dispose()
  }
}
