// Makes ordinary Codex and Claude chats producers of Observe: each journal commit under an
// explicit per-agent/project grant is adapted once and ingested. Without a grant the gate
// refuses before anything is read beyond the refusal, and the chat runs untouched.

import {
  TRAJECTORY_BATCH_LIMIT,
  TRAJECTORY_CAPABILITIES
} from '../../packages/plugin-sdk/trajectory'
import type { AgentJournalSnapshot } from '../../shared/agent-session-journal-types'
import { readJournalTrajectory } from '../../shared/agent-trajectory/journal-trajectory'
import {
  JOURNAL_TRAJECTORY_AGENTS,
  type JournalLineage
} from '../../shared/agent-trajectory/journal-trajectory-types'
import { TraceObservationError } from './trace-observation-error'
import type { TraceObservationService, TraceSessionCaller } from './trace-observation-service'

/** The slice of a chat's journal this producer reads. */
export type ObservedJournal = { snapshot: () => AgentJournalSnapshot }

export type ObservedJournalSources = {
  /** Asked each commit, because Observe can start after the chats do. */
  service: () => TraceObservationService | undefined
  record: (sessionId: string) => TraceSessionCaller['record'] | null
  log?: (message: string, error?: unknown) => void
}

/** One journal commit, offered to Observe. Never throws into the chat's delivery. */
/** Resolves when every commit offered so far has been collected or refused. */
export type ObserveJournalCommit = ((sessionId: string, journal: ObservedJournal) => void) & {
  settled: (sessionId: string) => Promise<void>
}

type JournalTraceState = {
  collection: string
  epoch: string | null
  lineage: JournalLineage | null
  /** Item revisions already offered under this collection, by item ID. */
  revisions: Map<string, number>
}

/** Bounds forgotten lineage; an evicted chat simply reads from its start again, and
 *  Observe deduplicates by event ID and revision. */
const MAX_TRACKED_CHATS = 256

function isRefusal(error: unknown): boolean {
  return error instanceof TraceObservationError && error.refusal !== 'storage_unavailable'
}

export function observedJournalTraces(sources: ObservedJournalSources): ObserveJournalCommit {
  const states = new Map<string, JournalTraceState>()
  const chains = new Map<string, Promise<void>>()

  const forget = (sessionId: string): void => {
    states.delete(sessionId)
  }

  const remember = (sessionId: string, state: JournalTraceState): void => {
    states.delete(sessionId)
    states.set(sessionId, state)
    while (states.size > MAX_TRACKED_CHATS) {
      const oldest = states.keys().next().value
      if (oldest === undefined) {
        break
      }
      states.delete(oldest)
    }
  }

  const collect = async (sessionId: string, journal: ObservedJournal): Promise<void> => {
    const service = sources.service()
    const record = service && sources.record(sessionId)
    if (!service || !record) {
      forget(sessionId)
      return
    }
    if (!(JOURNAL_TRAJECTORY_AGENTS as readonly string[]).includes(record.provider)) {
      forget(sessionId)
      return
    }
    // Only called host-side for this host's own chats, as in observedChatCollection.
    const caller: TraceSessionCaller = { record, holdsProof: true }
    let opening: Awaited<ReturnType<TraceObservationService['openCollection']>>
    try {
      opening = await service.openCollection(caller, TRAJECTORY_CAPABILITIES)
    } catch (error) {
      // No grant (or an ended one): nothing was read, and a later grant starts fresh.
      if (isRefusal(error)) {
        forget(sessionId)
      } else {
        throw error
      }
      return
    }
    const { collection, scope } = opening
    let state = states.get(sessionId)
    if (!state || state.collection !== collection) {
      state = { collection, epoch: null, lineage: null, revisions: new Map() }
    }
    const { cursor, items } = journal.snapshot()
    const { epoch } = cursor
    if (state.epoch !== null && state.epoch !== epoch) {
      // A rolled epoch invalidates cursors and lineage alike; read the rebuilt journal anew.
      // Observe's own opened-at gate still refuses anything from before consent.
      state = { collection, epoch, lineage: null, revisions: new Map() }
    }
    const changed = items.filter((item) => state.revisions.get(item.itemId) !== item.revision)
    if (changed.length === 0) {
      state.epoch = epoch
      remember(sessionId, state)
      return
    }
    let lineage = state.lineage
    let pending = changed
    try {
      while (pending.length > 0) {
        const read = readJournalTrajectory({
          scope: {
            project: scope.project,
            host: scope.host,
            session: scope.session,
            run: scope.session
          },
          epoch,
          items: pending,
          history: lineage
            ? { from: 'lineage', lineage }
            : { from: 'start', agent: record.provider },
          // A Pi stream reports its own work; never count the same stretches twice.
          coveredAgents: ['pi']
        })
        lineage = read.lineage
        for (let at = 0; at < read.events.length; at += TRAJECTORY_BATCH_LIMIT) {
          await service.ingest(
            caller,
            collection,
            read.events.slice(at, at + TRAJECTORY_BATCH_LIMIT)
          )
        }
        if (read.next === null || read.next === 0) {
          break
        }
        pending = pending.slice(read.next)
      }
    } catch (error) {
      if (isRefusal(error)) {
        forget(sessionId)
        return
      }
      // Storage failed mid-batch: offer the whole journal again next commit rather than
      // advance past events nobody kept.
      forget(sessionId)
      throw error
    }
    state.lineage = lineage
    state.epoch = epoch
    state.revisions = new Map(items.map((item) => [item.itemId, item.revision]))
    remember(sessionId, state)
  }

  const observe: ObserveJournalCommit = (sessionId, journal) => {
    const prior = chains.get(sessionId) ?? Promise.resolve()
    const next = prior
      .then(() => collect(sessionId, journal))
      .catch((error: unknown) => {
        sources.log?.('Quirky could not record a chat in Observe', error)
      })
    chains.set(sessionId, next)
    void next.finally(() => {
      if (chains.get(sessionId) === next) {
        chains.delete(sessionId)
      }
    })
  }
  observe.settled = async (sessionId) => {
    await chains.get(sessionId)
  }
  return observe
}
