import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/structured-agent-session-registry'
import type { CurrentStructuredApproval } from '../../native-chat/agent-session-wire/structured-agent-session-client-delivery'
import type {
  AgentSessionStatusSummary,
  AgentSessionTurnCompletionEvent
} from '../../../shared/agent-session-wire'
import type { AgentJournalApprovalItem } from '../../../shared/agent-session-journal-types'
import {
  formatQuirkySessionAddress,
  isQuirkySessionId
} from '../../../shared/quirky-session-address'
import { resolveStructuredWorkerIdentityForSession } from '../structured-worker-authority'
import { canonicalQuirkySessionId } from './canonical-quirky-session-id'
import type { OrchestrationDb } from './db'
import type { DispatchContextRow } from './types'
import {
  reportWorkerTurnStop,
  type WorkerTurnStopReason,
  type WorkerTurnStopReportDeps
} from './worker-turn-stop-report'

type ChatWorkerDispatch = { dispatch: DispatchContextRow; from: string }

type ApprovalDispatchStamp = { id: string; generation: number; epoch: string; fence: number }
const approvalDispatch = new WeakMap<AgentJournalApprovalItem, ApprovalDispatchStamp>()

export function chatWorkerApprovalWasRaisedFor(
  prompt: CurrentStructuredApproval,
  dispatch: DispatchContextRow
): boolean {
  const stamp = approvalDispatch.get(prompt.body)
  return (
    stamp?.id === dispatch.id &&
    stamp.generation === dispatch.consumer_generation &&
    stamp.epoch === prompt.epoch &&
    stamp.fence === prompt.fence
  )
}

/** The open Dispatch this session works, as a chat assignee or as a structured worker. */
export function chatWorkerDispatches(sessionId: string, db: OrchestrationDb): ChatWorkerDispatch[] {
  const found: ChatWorkerDispatch[] = []
  if (isQuirkySessionId(sessionId)) {
    // A `/clear` successor keeps its root's address, so the Dispatch names the root.
    const address = formatQuirkySessionAddress(canonicalQuirkySessionId(sessionId))
    const dispatch = db.getActiveDispatchForTerminal(address)
    if (dispatch) {
      found.push({ dispatch, from: address })
    }
  }
  const worker = resolveStructuredWorkerIdentityForSession(sessionId, db)
  const dispatch = worker && db.getActiveDispatchForTerminal(worker.handle, worker.paneKey)
  if (worker && dispatch && !found.some((entry) => entry.dispatch.id === dispatch.id)) {
    found.push({ dispatch, from: worker.handle })
  }
  return found
}

type ChatStop = {
  sessionId: string
  stopKey: string
  reason: WorkerTurnStopReason
}

/** A stopped or replaced turn is the user's own doing, so it doesn't alert the coordinator. */
function chatStop(event: AgentSessionTurnCompletionEvent): ChatStop | null {
  if (event.type === 'prompt') {
    const { sessionId, promptId } = event.prompt
    return { sessionId, stopKey: `prompt:${promptId}`, reason: 'needs-input' }
  }
  if (event.type !== 'completion') {
    return null
  }
  const { sessionId, turnId, awaitingUser, outcome } = event.completion
  if (outcome !== 'success' && outcome !== 'failure') {
    return null
  }
  return {
    sessionId,
    stopKey: `turn:${turnId}`,
    reason: outcome === 'failure' ? 'errored' : awaitingUser ? 'needs-input' : 'finished'
  }
}

/** Reports a chat worker whose turn ended (or stopped at a prompt) while its Dispatch is open. */
export function chatWorkerTurnStopReporter(deps: WorkerTurnStopReportDeps) {
  return (
    event: AgentSessionTurnCompletionEvent,
    readStatus: (
      sessionId: string
    ) => Pick<AgentSessionStatusSummary, 'status' | 'lastAssistantMessage'> | undefined
  ): void => {
    try {
      const stop = chatStop(event)
      const db = stop ? deps.getDb() : null
      const status = stop ? readStatus(stop.sessionId) : undefined
      // A queued follow-up can supersede an idle notice, but the coordinator still needs errors.
      if (
        !stop ||
        !db ||
        (event.type !== 'prompt' && stop.reason !== 'errored' && status?.status === 'working')
      ) {
        return
      }
      const approval =
        event.type === 'prompt'
          ? getStructuredAgentSessionHost()?.readCurrentApproval(
              stop.sessionId,
              event.prompt.promptId
            )
          : null
      const assignments = chatWorkerDispatches(stop.sessionId, db)
      const owner = assignments.length === 1 ? assignments[0]?.dispatch : undefined
      if (
        approval &&
        owner &&
        event.type === 'prompt' &&
        event.prompt.journalCursor?.epoch === approval.epoch &&
        !db.getFederatedDispatch(owner.id) &&
        !approvalDispatch.has(approval.body)
      ) {
        approvalDispatch.set(approval.body, {
          id: owner.id,
          generation: owner.consumer_generation,
          epoch: approval.epoch,
          fence: approval.fence
        })
      }
      for (const { dispatch, from } of assignments) {
        const mayReportApproval = db.getFederatedDispatch(dispatch.id) ? null : approval
        reportWorkerTurnStop(
          db,
          { kind: 'local', dispatch },
          {
            from,
            stopKey: stop.stopKey,
            reason: stop.reason,
            lastOutput: approval
              ? (mayReportApproval?.body.detail ?? undefined)
              : status?.lastAssistantMessage,
            ...(mayReportApproval && event.type === 'prompt'
              ? {
                  approval: { id: event.prompt.promptId, title: mayReportApproval.body.title }
                }
              : {})
          },
          deps
        )
      }
    } catch (error) {
      console.warn('[orchestration] chat worker stop report failed', error)
    }
  }
}
