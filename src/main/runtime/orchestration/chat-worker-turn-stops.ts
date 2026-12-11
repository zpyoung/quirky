import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/structured-agent-session-registry'
import type {
  AgentSessionStatusSummary,
  AgentSessionTurnCompletionEvent
} from '../../../shared/agent-session-wire'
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
      for (const { dispatch, from } of chatWorkerDispatches(stop.sessionId, db)) {
        reportWorkerTurnStop(
          db,
          { kind: 'local', dispatch },
          {
            from,
            stopKey: stop.stopKey,
            reason: stop.reason,
            lastOutput: approval?.body.detail ?? status?.lastAssistantMessage,
            ...(approval && event.type === 'prompt'
              ? {
                  approval: { id: event.prompt.promptId, title: approval.body.title }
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
