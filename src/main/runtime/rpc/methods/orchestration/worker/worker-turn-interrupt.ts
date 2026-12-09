import { agentHookServer } from '../../../../../agent-hooks/server'
import { hookRowAgentPhase } from '../../../../../../shared/agent-transitions'
import type { DispatchContextRow } from '../../../../orchestration/types'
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
  if (active.has(dispatchId)) {
    return 'stop requested'
  }
  const stop = prepareWorkerInterrupt(runtime, dispatch)
  if (!stop) {
    nudge()
    return 'stop unavailable'
  }
  const operation = stop()
    .catch(() => undefined)
    .finally(() => {
      active.delete(dispatchId)
      nudge()
    })
  active.set(dispatchId, operation)
  return 'stop requested'
}

function prepareWorkerInterrupt(runtime: QuirkyRuntimeService, dispatch: DispatchContextRow) {
  const { id: dispatchId, assignee_handle: assignee } = dispatch
  if (!assignee) {
    return null
  }
  const db = runtime.getOrchestrationDb()
  const currentDispatch = (): boolean => {
    const current = db.getDispatchContextById(dispatchId)
    return (
      current?.status === 'dispatched' &&
      current.consumer_generation === dispatch.consumer_generation &&
      current.assignee_handle === assignee
    )
  }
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
      return null
    }
    const record = host.deps.store.getRecord(sessionId)
    const work = host.currentWork(sessionId)
    const turnId = work?.activeTurnId()
    const status = host.readStatusSummary(sessionId)
    const admitInterrupt = (): boolean => {
      const current = host.currentWork(sessionId)
      const status = host.readStatusSummary(sessionId)
      return (
        currentDispatch() &&
        status?.status === 'working' &&
        status.hostExecutionOwned === true &&
        current?.activeTurnId() === turnId &&
        current?.hasActionablePrompt() === false
      )
    }
    if (
      !record ||
      !turnId ||
      !['claude', 'codex'].includes(record.provider) ||
      status?.stopping ||
      !admitInterrupt()
    ) {
      return null
    }
    return async () => {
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
          turnId,
          admitInterrupt
        }
      )
    }
  }

  const worker = db.getWorkerDispatch(dispatchId)
  const agent = worker && recordedWorkerLaunch(worker)?.agent
  const paneKey = runtime.getTerminalPaneKey(assignee) ?? dispatch.assignee_pane_key
  if (
    (agent !== 'claude' && agent !== 'codex') ||
    (paneKey && terminalWorkerHasPrompt(runtime, paneKey, dispatchId))
  ) {
    return null
  }
  return () => stopTerminalWorker(runtime, dispatchId, agent, currentDispatch)
}

function terminalWorkerHasPrompt(
  runtime: QuirkyRuntimeService,
  paneKey: string,
  dispatchId: string
): boolean {
  return (
    runtime.terminalWorkerApprovals.hasHeldForPane(paneKey, dispatchId) ||
    agentHookServer.readWorkerTerminalHookBlock(paneKey) === 'prompt'
  )
}

async function stopTerminalWorker(
  runtime: QuirkyRuntimeService,
  dispatchId: string,
  agent: 'claude' | 'codex',
  currentDispatch: () => boolean
): Promise<void> {
  const db = runtime.getOrchestrationDb()
  const observed = await inspectWorkerTerminal(runtime, db, dispatchId)
  const handle = observed.terminalHandle
  if (!observed.exact || observed.status !== 'live' || !handle) {
    return
  }
  const status = await runtime.getTerminalAgentStatus(handle)
  if (!status.isRunningAgent || status.status !== 'working') {
    return
  }
  const pane = runtime.getTerminalPaneKey(handle)
  const before = pane ? runtime.agentTransitions.latestRow(pane) : null
  const turnStartedAt = before?.turnStartedAt ?? before?.stateStartedAt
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
          const status = await runtime.getTerminalAgentStatus(handle)
          if (!status.isRunningAgent || status.status !== 'working') {
            throw new Error('The worker stopped working before the interrupt could be sent.')
          }
        },
        reserveWrite: () => {
          const currentPane = runtime.getTerminalPaneKey(handle)
          const row = currentPane && runtime.agentTransitions.latestRow(currentPane)
          if (
            !currentPane ||
            !currentDispatch() ||
            terminalWorkerHasPrompt(runtime, currentPane, dispatchId) ||
            (row &&
              (hookRowAgentPhase(row) !== 'working' ||
                (turnStartedAt !== undefined &&
                  (row.turnStartedAt ?? row.stateStartedAt) !== turnStartedAt))) ||
            !db.isDispatchProcessCurrent({
              dispatchId,
              paneKey: currentPane,
              processIncarnation: runtime.getTerminalProcessIncarnation(handle)
            })
          ) {
            throw new Error('The worker changed or has a pending prompt; no interrupt was sent.')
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
