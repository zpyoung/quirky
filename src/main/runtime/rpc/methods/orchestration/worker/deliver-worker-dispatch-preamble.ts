import type { RuntimeTerminalSend } from '../../../../../../shared/runtime-terminal-contracts'
import type { QuirkyRuntimeService } from '../../../../quirky-runtime'
import type { OrchestrationDb } from '../../../../orchestration/db'
import {
  formatQuirkySessionAddress,
  isQuirkySessionId
} from '../../../../../../shared/quirky-session-address'
import { canonicalQuirkySessionId } from '../../../../orchestration/canonical-quirky-session-id'
import { quirkySessionIdOrHandle } from '../../../../orchestration/orchestration-party'
import { buildDispatchPreamble } from '../../../../orchestration/preamble'
import { sendAgentTurn } from '../../../../orchestration/send-agent-turn'
import { createWorkerBriefWriteGuard } from '../../../../launched-agent-write-guard'
import { sendStructuredWorkerPreamble } from '../../orchestration-structured-worker-session'
import { chatAssigneeSessionId } from '../../../../orchestration/chat-assignee'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { sendChatTask, type ChatTaskDelivery } from '../chat-task-delivery'
import { dispatchTaskSource } from '../../../../orchestration/dispatch-task-source'
import type { AgentMessageSource } from '../../../../../../shared/agent-session-message-source'
import type { WorkerTurnStartObservation } from './worker-start-turn-observation'
import type { createStructuredWorkerSessionForWorktree } from './worker-topology'
import { parseWorkerTerminalHostScope } from '../../../../../../shared/worker-terminal-host-scope'
import { waitForAgentPromptPromise } from '../../../../quirky-runtime-core'
import { workerTerminalLeaseIsCurrent } from './worker-terminal-release-lease'

type StructuredSession = Awaited<ReturnType<typeof createStructuredWorkerSessionForWorktree>> | null

/**
 * Hands a started worker the dispatch preamble, over whichever transport it has.
 *
 * The preamble differs only in how it names the worker and calls it a chat or a terminal: a worker
 * is taught the same verbs whichever mode it runs in, and only the delivery differs — a PTY write
 * returns a queued/accepted receipt, while a structured turn is acknowledged, still held for an
 * agent that has not started, or throws. Held is a turn start nobody observed yet: the start is left
 * unknown, not torn down. A chat's task is a queued send, held as a card while the chat is busy:
 * handed over, with its start unobserved, as a busy terminal holding typed input is.
 */
export async function deliverWorkerDispatchPreamble(args: {
  runtime: QuirkyRuntimeService
  db: OrchestrationDb
  structuredSession: StructuredSession
  terminalHandle: string
  dispatchId: string
  dispatchDepth: number
  runId: string
  taskId: string
  taskSpec: string
  coordinatorHandle: string
  devMode: boolean | undefined
  requestId: string
  /** The agent this worker start launched into `terminalHandle`; absent for a caller's terminal. */
  launchedAgent?: string | null
  /** One deadline for readiness and first-prompt foreground admission. */
  readinessDeadline?: number
}): Promise<{
  prompt?: RuntimeTerminalSend['prompt']
  structuredTurnStart?: WorkerTurnStartObservation
}> {
  const { runtime, structuredSession, terminalHandle } = args
  const preamble = buildDispatchPreamble({
    // Depth only. A worker is taught the same verbs whichever mode it runs in, so this must not
    // become a second gate: resolving the caller's worktree is what lets a structured worker
    // dispatch sub-workers exactly like a PTY one.
    canDispatchSubWorkers: args.dispatchDepth < runtime.getNestedWorkerMaxDepth(),
    taskId: args.taskId,
    dispatchId: args.dispatchId,
    taskSpec: args.taskSpec,
    coordinatorHandle: quirkySessionIdOrHandle(args.coordinatorHandle, args.db),
    // Its mailbox stays keyed by the handle; its commands name its Quirky session ID, which binds to it.
    workerHandle:
      structuredSession && isQuirkySessionId(structuredSession.identity.sessionId)
        ? formatQuirkySessionAddress(canonicalQuirkySessionId(structuredSession.identity.sessionId))
        : terminalHandle,
    devMode: args.devMode,
    cliCommand: runtime.getTerminalOrchestrationCliCommand(terminalHandle)
  })
  if (chatAssigneeSessionId(terminalHandle)) {
    const dispatch = args.db.getDispatchContextById(args.dispatchId)
    if (!dispatch) {
      throw new OrchestrationError(
        'dispatch_not_found',
        `Dispatch ${args.dispatchId} was not found.`
      )
    }
    const from = workerTaskSource(args)
    const delivery = await sendChatTask({ db: args.db, dispatch, from, preamble })
    return { structuredTurnStart: chatTaskTurnStart(delivery) }
  }
  if (structuredSession) {
    const delivery = await sendStructuredWorkerPreamble({
      host: structuredSession.host,
      sessionId: structuredSession.identity.sessionId,
      dispatchId: args.dispatchId,
      preamble,
      from: workerTaskSource(args),
      ...(args.readinessDeadline === undefined
        ? {}
        : { budgetMs: Math.max(0, args.readinessDeadline - Date.now()) })
    })
    return {
      structuredTurnStart:
        delivery === 'accepted'
          ? { verdict: 'observed' }
          : {
              verdict: 'unobserved',
              reason:
                'The dispatch preamble was accepted, but the agent had not started to take it. It ' +
                'is delivered when the agent starts; if the worker then reports, this Dispatch ' +
                'settles normally.'
            }
    }
  }
  // A shell back at its prompt also reads as ready, so the brief needs the agent found in front.
  const scope =
    args.launchedAgent === 'omp'
      ? parseWorkerTerminalHostScope(
          args.db.getDispatchContextById(args.dispatchId)?.host_scope ?? null
        )
      : null
  const checkExactOmp =
    args.launchedAgent === 'omp' && scope?.kind !== 'ssh' && scope?.kind !== 'wsl'
  const briefGuard = checkExactOmp
    ? null
    : createWorkerBriefWriteGuard(runtime, args.launchedAgent, !!args.launchedAgent)
  const beforeWrite = checkExactOmp ? guardLocalOmpWorkerBrief(args) : briefGuard?.beforeWrite
  try {
    const sent = await sendAgentTurn({
      kind: 'terminal',
      runtime,
      handle: terminalHandle,
      ...(beforeWrite ? { beforeWrite } : {}),
      turn: { purpose: 'dispatch-preamble', body: preamble, operationId: args.requestId }
    })
    return { prompt: sent.prompt }
  } finally {
    briefGuard?.dispose()
  }
}

function guardLocalOmpWorkerBrief(args: {
  runtime: QuirkyRuntimeService
  db: OrchestrationDb
  terminalHandle: string
  dispatchId: string
  readinessDeadline?: number
}): (ptyId: string) => Promise<void> {
  const { runtime, db, terminalHandle, dispatchId, readinessDeadline = 0 } = args
  const ownsIdleStart = (): boolean => {
    const resource = db.getWorkerTerminalResourceByOwner(dispatchId)
    return (
      resource?.ownership_state === 'owned' &&
      db.getWorkerDispatch(dispatchId)?.state === 'starting' &&
      db.isDispatchProcessCurrent({
        dispatchId,
        paneKey: resource.pane_key,
        processIncarnation: resource.process_incarnation
      }) &&
      workerTerminalLeaseIsCurrent(runtime, db, dispatchId, resource, terminalHandle) &&
      !runtime.isWorkerAgentInTurn(resource)
    )
  }
  return async (ptyId) => {
    const remaining = readinessDeadline - Date.now()
    if (remaining <= 0 || !ownsIdleStart()) {
      throw new Error('agent_not_in_foreground')
    }
    const proven = await waitForAgentPromptPromise(
      runtime.hasFreshWorkerOmpForeground(ptyId),
      AbortSignal.timeout(Math.min(Math.ceil(remaining), 2 ** 31 - 1))
    ).catch(() => false)
    if (!proven || Date.now() >= readinessDeadline || !ownsIdleStart()) {
      throw new Error('agent_not_in_foreground')
    }
  }
}

function chatTaskTurnStart(delivery: ChatTaskDelivery): WorkerTurnStartObservation {
  switch (delivery) {
    case 'accepted':
      return { verdict: 'observed' }
    case 'pending':
      return {
        verdict: 'unobserved',
        reason:
          "The task was accepted, but the chat's agent had not started to take it. If the worker " +
          'then reports, this Dispatch settles normally.'
      }
    case 'queued':
      return {
        verdict: 'unobserved',
        reason:
          "The task is waiting as a card in the chat's queue and is sent when the queue reaches " +
          'it. If the worker then reports, this Dispatch settles normally. worker-abandon ' +
          'settles the Dispatch but does not remove the card from the chat.'
      }
  }
}

/** Who the task is from, for a worker whose chat shows the sender. */
function workerTaskSource(args: {
  runtime: QuirkyRuntimeService
  db: OrchestrationDb
  dispatchId: string
  runId: string
  taskId: string
  coordinatorHandle: string
}): AgentMessageSource {
  return dispatchTaskSource({
    db: args.db,
    dispatch: { id: args.dispatchId, run_id: args.runId, task_id: args.taskId },
    from: args.coordinatorHandle,
    senderName: (party, reported) => args.runtime.orchestrationSenderNames.nameOf(party, reported)
  })
}
