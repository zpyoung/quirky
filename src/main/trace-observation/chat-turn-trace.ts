// What Observe holds of one turn of one chat. A trace says what happened and never what it proves,
// so this gives event IDs and how whole the record is, and no verdict.

import type { TrajectoryEvent } from '../../packages/plugin-sdk/trajectory'
import { traceToken } from '../trajectory-capture/trace-event-envelope'
import type { ChatTraceSince } from './collected-trace-events'
import type { ObservedChatSources } from './observed-chat-collection'
import {
  TraceObservationError,
  type TraceObservationService,
  type TraceSessionCaller
} from './trace-observation-service'

type ChatTurnTrace = {
  state: 'recorded' | 'incomplete' | 'off' | 'unavailable'
  /** The turn's end first, then its failed calls. */
  evidence: string[]
}
export type ReadChatTurnTrace = (sessionId: string, turnId: string) => Promise<ChatTurnTrace>

const EVIDENCE_LIMIT = 5
const CHATS_REMEMBERED = 32
const TURNS_REMEMBERED = 16

type TurnFacts = { end: string | null; failed: Set<string> }
/** How far a chat's events were read, so each question reads only the new ones. */
type ReadSoFar = ChatTraceSince & { turns: Map<string, TurnFacts> }

function note(turns: Map<string, TurnFacts>, event: TrajectoryEvent): void {
  const { turn } = event.scope
  if (typeof turn !== 'string') {
    return
  }
  const facts = turns.get(turn) ?? { end: null, failed: new Set() }
  turns.set(turn, facts)
  if (event.type === 'settlement' && event.target === 'turn') {
    facts.end = event.id
  } else if (event.type === 'tool' && event.phase === 'ended' && event.outcome === 'failure') {
    facts.failed.add(event.id)
  }
  forgetPast(turns, TURNS_REMEMBERED)
}

function forgetPast(entries: Map<string, unknown>, limit: number): void {
  for (const oldest of [...entries.keys()].slice(0, Math.max(0, entries.size - limit))) {
    entries.delete(oldest)
  }
}

export function chatTurnTraces(sources: ObservedChatSources): ReadChatTurnTrace {
  const chats = new Map<string, ReadSoFar>()

  async function read(
    service: TraceObservationService,
    record: TraceSessionCaller['record'],
    turnId: string
  ): Promise<ChatTurnTrace> {
    const { sessionId } = record
    const known = chats.get(sessionId) ?? null
    const own = { since: known }
    const { collection, position, events, coverage } = await service.collectedOfChat(record, own)
    const turns = known?.collection === collection ? known.turns : new Map<string, TurnFacts>()
    events.forEach((event) => note(turns, event))
    chats.delete(sessionId)
    chats.set(sessionId, { collection, position, turns })
    forgetPast(chats, CHATS_REMEMBERED)
    const name = traceToken(service.captureKey(collection), turnId)
    const facts = turns.get(service.storedName(collection, name))
    const isWhole = facts?.end && coverage.missing === 0
    return {
      state: isWhole ? 'recorded' : 'incomplete',
      evidence: facts
        ? [...(facts.end ? [facts.end] : []), ...facts.failed].slice(0, EVIDENCE_LIMIT)
        : []
    }
  }

  return async (sessionId, turnId) => {
    const service = sources.service()
    const record = service && sources.record(sessionId)
    if (!service || !record) {
      return { state: 'off', evidence: [] }
    }
    try {
      return await read(service, record, turnId)
    } catch (error) {
      const isRefused =
        error instanceof TraceObservationError && error.refusal !== 'storage_unavailable'
      return { state: isRefused ? 'off' : 'unavailable', evidence: [] }
    }
  }
}
