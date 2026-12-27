// Makes ordinary Codex and Claude chats producers of Observe: journal commits under an
// explicit per-agent/project grant are adapted incrementally and ingested. Commits coalesce
// into one bounded re-read per drain; without a grant the gate refuses before any snapshot,
// and no state beyond the session's own shell is kept.

import {
  TRAJECTORY_BATCH_LIMIT,
  TRAJECTORY_CAPABILITIES
} from '../../packages/plugin-sdk/trajectory'
import type {
  AgentJournalCursor,
  AgentJournalRenderItem,
  AgentJournalSnapshot
} from '../../shared/agent-session-journal-types'
import { readJournalTrajectory } from '../../shared/agent-trajectory/journal-trajectory'
import {
  JOURNAL_TRAJECTORY_AGENTS,
  type JournalLineage
} from '../../shared/agent-trajectory/journal-trajectory-types'
import { journalLifecycleMutationItemId } from '../native-chat/agent-session-journal/journal-lifecycle-mutation'
import type { JournalReadSince } from '../native-chat/agent-session-journal/journal-store-contracts'
import { failureName } from './trace-failure-name'
import { TraceObservationError } from './trace-observation-error'
import type { TraceObservationService, TraceSessionCaller } from './trace-observation-service'

/** The slice of a chat's journal this producer reads. */
export type ObservedJournal = {
  snapshot: () => AgentJournalSnapshot
  cursor: () => AgentJournalCursor
  readSince: (cursor: AgentJournalCursor) => JournalReadSince
  item: (itemId: string) => AgentJournalRenderItem | null
}

export type ObservedJournalSources = {
  /** Asked per drain, because Observe can start after the chats do. */
  service: () => TraceObservationService | undefined
  record: (sessionId: string) => TraceSessionCaller['record'] | null
  /** Receives a failure's name only, never its values. */
  log?: (message: string) => void
}

/** One journal commit, offered to Observe. Never throws into the chat's delivery. */
export type ObserveJournalCommit = ((sessionId: string, journal: ObservedJournal) => void) & {
  settled: (sessionId: string) => Promise<void>
}

type JournalTraceState = {
  journal: ObservedJournal
  collection: string | null
  epoch: string | null
  cursor: AgentJournalCursor | null
  lineage: JournalLineage | null
  /** Item revisions offered by a snapshot pass, by item ID. Bounded; see MAX_REVISIONS. */
  revisions: Map<string, number>
  running: boolean
  dirty: boolean
  runId: number
  drain: Promise<void> | null
}

/** Bounds tracked chats; an evicted chat simply reads from its start again under a grant. */
const MAX_TRACKED_CHATS = 256
/** Bounds snapshot-pass dedup state per chat. Past it, incremental reads carry on without the
 *  map (Observe deduplicates by event ID and revision) and a later snapshot pass re-offers. */
const MAX_REVISIONS = 16_384

function isRefusal(error: unknown): boolean {
  return error instanceof TraceObservationError && error.refusal !== 'storage_unavailable'
}

function sameRecord(
  a: TraceSessionCaller['record'] | null,
  b: TraceSessionCaller['record'] | null
): boolean {
  return (
    a !== null &&
    b !== null &&
    a.sessionId === b.sessionId &&
    a.provider === b.provider &&
    a.location.executionHostId === b.location.executionHostId &&
    a.location.workspaceId === b.location.workspaceId &&
    a.location.workspaceKind === b.location.workspaceKind &&
    a.location.wslDistro === b.location.wslDistro
  )
}

/** Items a journal tail touched, in first-touch order. */
function touchedItemIds(read: Extract<JournalReadSince, { ok: true }>): string[] {
  const ids: string[] = []
  const seen = new Set<string>()
  const add = (itemId: string): void => {
    if (!seen.has(itemId)) {
      seen.add(itemId)
      ids.push(itemId)
    }
  }
  for (const row of read.rows) {
    if (row.kind === 'item' || row.kind === 'tombstone') {
      add(row.itemId)
    } else if (row.kind === 'lifecycle-batch') {
      for (const mutation of row.mutations) {
        add(journalLifecycleMutationItemId(mutation))
      }
    }
  }
  return ids
}

export function observedJournalTraces(sources: ObservedJournalSources): ObserveJournalCommit {
  const states = new Map<string, JournalTraceState>()

  const freshState = (journal: ObservedJournal): JournalTraceState => ({
    journal,
    collection: null,
    epoch: null,
    cursor: null,
    lineage: null,
    revisions: new Map(),
    running: false,
    dirty: false,
    runId: 0,
    drain: null
  })

  const clearCaptured = (state: JournalTraceState): void => {
    state.collection = null
    state.epoch = null
    state.cursor = null
    state.lineage = null
    state.revisions = new Map()
  }

  const stateFor = (sessionId: string, journal: ObservedJournal): JournalTraceState => {
    const held = states.get(sessionId)
    // A replaced journal (reopen, epoch rebuild) invalidates every cursor and lineage held for it.
    if (held && held.journal === journal) {
      states.delete(sessionId)
      states.set(sessionId, held)
      return held
    }
    const state = freshState(journal)
    states.set(sessionId, state)
    while (states.size > MAX_TRACKED_CHATS) {
      const oldest = states.keys().next().value
      if (oldest === undefined) {
        break
      }
      states.delete(oldest)
    }
    return state
  }

  const collect = async (
    sessionId: string,
    state: JournalTraceState,
    runId: number
  ): Promise<void> => {
    const current = (): boolean => states.get(sessionId) === state && state.runId === runId
    const { journal } = state
    const service = sources.service()
    const first = service ? sources.record(sessionId) : null
    if (
      !service ||
      !first ||
      !(JOURNAL_TRAJECTORY_AGENTS as readonly string[]).includes(first.provider)
    ) {
      clearCaptured(state)
      return
    }
    // Only called host-side for this host's own chats, as in observedChatCollection.
    const caller: TraceSessionCaller = { record: first, holdsProof: true }
    let opening: Awaited<ReturnType<TraceObservationService['openCollection']>>
    try {
      opening = await service.openCollection(caller, TRAJECTORY_CAPABILITIES)
    } catch (error) {
      if (isRefusal(error)) {
        clearCaptured(state)
        return
      }
      throw error
    }
    // The await above is where a provider switch lands: re-read before attributing any row.
    if (!current() || !sameRecord(first, sources.record(sessionId))) {
      clearCaptured(state)
      return
    }
    const { collection, scope } = opening
    if (state.collection !== collection) {
      state.collection = collection
      state.cursor = null
      state.lineage = null
      state.revisions = new Map()
      state.epoch = null
    }

    let items: AgentJournalRenderItem[]
    let afterCursor: AgentJournalCursor
    let snapshotItems: readonly AgentJournalRenderItem[] | null = null
    const tail = state.cursor ? journal.readSince(state.cursor) : null
    if (tail?.ok) {
      afterCursor = tail.cursor
      items = touchedItemIds(tail)
        .map((itemId) => journal.item(itemId))
        .filter(
          (item): item is AgentJournalRenderItem =>
            item !== null && state.revisions.get(item.itemId) !== item.revision
        )
    } else {
      // First grant, a changed collection, or a cursor the journal can no longer resume from:
      // one snapshot pass. Observe's opened-at gate refuses anything from before consent.
      if (tail) {
        state.lineage = null
        state.revisions = new Map()
      }
      const snapshot = journal.snapshot()
      snapshotItems = snapshot.items
      afterCursor = snapshot.cursor
      items = snapshot.items.filter((item) => state.revisions.get(item.itemId) !== item.revision)
    }
    if (items.length === 0) {
      state.cursor = afterCursor
      state.epoch = afterCursor.epoch
      return
    }
    // Rows are read; confirm the chat is still the one whose grant opened them.
    const recordNow = sources.record(sessionId)
    if (!current() || !sameRecord(first, recordNow)) {
      clearCaptured(state)
      return
    }

    let lineage = state.lineage
    let pending = items
    while (pending.length > 0) {
      const read = readJournalTrajectory({
        scope: {
          project: scope.project,
          host: scope.host,
          session: scope.session,
          run: scope.session
        },
        epoch: afterCursor.epoch,
        items: pending,
        history: lineage ? { from: 'lineage', lineage } : { from: 'start', agent: first.provider },
        // A Pi stream reports its own work; never count the same stretches twice.
        coveredAgents: ['pi']
      })
      lineage = read.lineage
      for (let at = 0; at < read.events.length; at += TRAJECTORY_BATCH_LIMIT) {
        if (!current() || !sameRecord(first, sources.record(sessionId))) {
          clearCaptured(state)
          return
        }
        await service.ingest(caller, collection, read.events.slice(at, at + TRAJECTORY_BATCH_LIMIT))
      }
      if (read.next === null || read.next === 0) {
        break
      }
      pending = pending.slice(read.next)
    }

    state.lineage = lineage
    state.epoch = afterCursor.epoch
    state.cursor = afterCursor
    if (snapshotItems) {
      state.revisions =
        snapshotItems.length <= MAX_REVISIONS
          ? new Map(snapshotItems.map((item) => [item.itemId, item.revision]))
          : new Map()
    } else {
      for (const item of items) {
        state.revisions.set(item.itemId, item.revision)
      }
      if (state.revisions.size > MAX_REVISIONS) {
        state.revisions = new Map()
      }
    }
  }

  const drain = async (sessionId: string, state: JournalTraceState): Promise<void> => {
    try {
      while (state.dirty && states.get(sessionId) === state) {
        state.dirty = false
        const runId = state.runId + 1
        state.runId = runId
        try {
          await collect(sessionId, state, runId)
        } catch (error) {
          if (isRefusal(error)) {
            clearCaptured(state)
          } else {
            // Storage failed mid-batch: offer again from a snapshot pass on the next commit
            // rather than advance past events nobody kept. Only the failure's name is logged.
            clearCaptured(state)
            sources.log?.(`Quirky could not record a chat in Observe (${failureName(error)})`)
          }
        }
      }
    } finally {
      state.running = false
      state.drain = null
    }
  }

  const observe: ObserveJournalCommit = (sessionId, journal) => {
    const state = stateFor(sessionId, journal)
    state.dirty = true
    if (state.running) {
      return
    }
    state.running = true
    state.drain = drain(sessionId, state)
  }
  observe.settled = async (sessionId) => {
    await states.get(sessionId)?.drain
  }
  return observe
}
