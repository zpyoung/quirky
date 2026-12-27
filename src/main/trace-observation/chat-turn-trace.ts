// What Observe holds of one turn of one chat. A trace says what happened and never what it proves,
// so this gives event IDs and how whole the record is, and no verdict.

import { fingerprintToken } from '../../shared/agent-trajectory/trajectory-token'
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
/** `since` is no later than the turn's first event. `journalItemId` is the journal turn row's
 *  item ID, for turns an ordinary chat's adapter named from it rather than from `turnId`. */
export type TracedTurn = { turnId: string; since: number; journalItemId?: string }
export type ReadChatTurnTrace = (sessionId: string, turn: TracedTurn) => Promise<ChatTurnTrace>

const EVIDENCE_LIMIT = 5

/** The chat asked about is still the chat the record was read for, provider and place included. */
function sameSession(
  a: TraceSessionCaller['record'],
  b: TraceSessionCaller['record'] | null
): boolean {
  return (
    b !== null &&
    a.sessionId === b.sessionId &&
    a.provider === b.provider &&
    a.location.executionHostId === b.location.executionHostId &&
    a.location.workspaceId === b.location.workspaceId &&
    a.location.workspaceKind === b.location.workspaceKind &&
    a.location.wslDistro === b.location.wslDistro
  )
}

async function read(
  service: TraceObservationService,
  record: TraceSessionCaller['record'],
  { turnId, since, journalItemId }: TracedTurn,
  revalidate: () => TraceSessionCaller['record'] | null
): Promise<ChatTurnTrace> {
  const { collection, events, isWhole, revoked } = await service.sentByChat(record, since)
  // A stopped or rotated grant's leftovers are history for a person, never evidence for a chat.
  if (revoked || !sameSession(record, revalidate())) {
    return { state: 'off', evidence: [] }
  }
  const names = [service.storedName(collection, traceToken(service.captureKey(collection), turnId))]
  if (journalItemId) {
    // Ordinary chats: the journal adapter named the turn from its row under the session handle.
    const session = service.storedName(collection, record.sessionId)
    names.push(service.storedName(collection, fingerprintToken('turn', session, journalItemId)))
  }
  const own = events.filter(
    ({ scope }) => typeof scope.turn === 'string' && names.includes(scope.turn)
  )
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
      return await read(service, record, turn, () => sources.record(sessionId))
    } catch (error) {
      const isRefused =
        error instanceof TraceObservationError && error.refusal !== 'storage_unavailable'
      return { state: isRefused ? 'off' : 'unavailable', evidence: [] }
    }
  }
}
