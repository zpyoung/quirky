// What Observe holds of one turn of one chat. A trace says what happened and never what it proves,
// so this gives event IDs and how whole the record is, and no verdict.

import { traceToken } from '../trajectory-capture/trace-event-envelope'
import { endsPartlyCollectedTurn } from './collected-trace-events'
import type { ObservedChatSources } from './observed-chat-collection'
import type { TraceObservationService, TraceSessionCaller } from './trace-observation-service'
import { TraceObservationError } from './trace-observation-error'

type ChatTurnTrace = {
  state: 'recorded' | 'incomplete' | 'off' | 'unavailable'
  /** The turn's end first, then its failed calls. */
  evidence: string[]
}
/** `since` is no later than the turn's first event. */
export type TracedTurn = { turnId: string; since: number }
export type ReadChatTurnTrace = (sessionId: string, turn: TracedTurn) => Promise<ChatTurnTrace>

const EVIDENCE_LIMIT = 5

async function read(
  service: TraceObservationService,
  record: TraceSessionCaller['record'],
  { turnId, since }: TracedTurn
): Promise<ChatTurnTrace> {
  const { collection, events, isWhole } = await service.sentByChat(record, since)
  const name = service.storedName(collection, traceToken(service.captureKey(collection), turnId))
  const own = events.filter(({ scope }) => scope.turn === name)
  const end = own.findLast((event) => event.type === 'settlement' && event.target === 'turn')
  const failed = own.filter(
    (event) => event.type === 'tool' && event.phase === 'ended' && event.outcome === 'failure'
  )
  return {
    state: end && isWhole && !endsPartlyCollectedTurn(end) ? 'recorded' : 'incomplete',
    evidence: [...(end ? [end] : []), ...failed].slice(0, EVIDENCE_LIMIT).map(({ id }) => id)
  }
}

export function chatTurnTraces(sources: ObservedChatSources): ReadChatTurnTrace {
  return async (sessionId, turn) => {
    const service = sources.service()
    const record = service && sources.record(sessionId)
    if (!service || !record) {
      return { state: 'off', evidence: [] }
    }
    try {
      return await read(service, record, turn)
    } catch (error) {
      const isRefused =
        error instanceof TraceObservationError && error.refusal !== 'storage_unavailable'
      return { state: isRefused ? 'off' : 'unavailable', evidence: [] }
    }
  }
}
