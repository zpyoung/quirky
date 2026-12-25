// What Observe holds of one turn of one chat. A trace says what happened and never what it proves,
// so this gives event IDs and how whole the record is, and no verdict.

import { TRAJECTORY_CAPABILITIES, type TrajectoryEvent } from '../../packages/plugin-sdk/trajectory'
import { traceToken } from '../trajectory-capture/trace-event-envelope'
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
const PAGE_EVENTS = 256
const CHATS_REMEMBERED = 32
const TURNS_REMEMBERED = 16

type TurnFacts = { end: string | null; failed: Set<string> }
/** How far a chat's events were read, so each question reads only the new ones. */
type ReadSoFar = { collection: string; cursor?: string; turns: Map<string, TurnFacts> }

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
    caller: TraceSessionCaller,
    turnId: string
  ): Promise<ChatTurnTrace> {
    const { sessionId } = caller.record
    const { collection, scope } = await service.openCollection(caller, TRAJECTORY_CAPABILITIES)
    const known = chats.get(sessionId)
    const chat: ReadSoFar =
      known?.collection === collection ? known : { collection, turns: new Map() }
    chats.delete(sessionId)
    chats.set(sessionId, chat)
    forgetPast(chats, CHATS_REMEMBERED)
    const name = (value: string): string =>
      service.storedName(collection, traceToken(service.captureKey(collection), value))
    const run = name(scope.session)
    for (;;) {
      const page = await service.readAsSession(caller, undefined, {
        collection,
        run,
        cursor: chat.cursor,
        limit: PAGE_EVENTS
      })
      if (page.status === 'reset') {
        chats.delete(sessionId)
        return { state: 'unavailable', evidence: [] }
      }
      page.events.forEach((event) => note(chat.turns, event))
      chat.cursor = page.cursor
      if (!page.more) {
        const facts = chat.turns.get(name(turnId))
        const isWhole = facts?.end && page.coverage.missing === 0
        return {
          state: isWhole ? 'recorded' : 'incomplete',
          evidence: facts
            ? [...(facts.end ? [facts.end] : []), ...facts.failed].slice(0, EVIDENCE_LIMIT)
            : []
        }
      }
    }
  }

  return async (sessionId, turnId) => {
    const service = sources.service()
    const record = service && sources.record(sessionId)
    if (!service || !record) {
      return { state: 'off', evidence: [] }
    }
    try {
      // This host asks for itself, about a chat it owns.
      return await read(service, { record, holdsProof: true }, turnId)
    } catch (error) {
      const isRefused =
        error instanceof TraceObservationError && error.refusal !== 'storage_unavailable'
      return { state: isRefused ? 'off' : 'unavailable', evidence: [] }
    }
  }
}
