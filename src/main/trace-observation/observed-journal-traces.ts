// Makes ordinary Codex and Claude chats producers of Observe: journal commits under an
// explicit per-agent/project grant are adapted incrementally and ingested. Only rows whose
// host-proven stretch belongs to the grant's agent are ever offered; commits coalesce into
// one bounded re-read per drain, and no live journal is retained for an ungranted chat.

import {
  TRAJECTORY_BATCH_LIMIT,
  TRAJECTORY_CAPABILITIES
} from '../../packages/plugin-sdk/trajectory'
import {
  agentJournalItemPosition,
  compareAgentJournalItems,
  compareAgentJournalPositions
} from '../../shared/agent-session-journal-position'
import type {
  AgentJournalCursor,
  AgentJournalPosition,
  AgentJournalRenderItem,
  AgentJournalSnapshot
} from '../../shared/agent-session-journal-types'
import type { AgentJournalSwitchItem } from '../../shared/agent-session-switch-item'
import { readJournalTrajectory } from '../../shared/agent-trajectory/journal-trajectory'
import {
  JOURNAL_TRAJECTORY_AGENTS,
  type JournalLineage
} from '../../shared/agent-trajectory/journal-trajectory-types'
import { journalLifecycleMutationItemId } from '../native-chat/agent-session-journal/journal-lifecycle-mutation'
import type { JournalReadSince } from '../native-chat/agent-session-journal/journal-store-contracts'
import { failureName } from './trace-failure-name'
import { TraceObservationError } from './trace-observation-error'
import { sameTraceSession } from './trace-session-identity'
import type { TraceObservationService, TraceSessionCaller } from './trace-observation-service'

/** The slice of a chat's journal this producer reads. `agent` is the journal's own creating
 *  agent, proved by the host that opened it — the anchor every stretch is checked against. */
export type ObservedJournal = {
  snapshot: () => AgentJournalSnapshot
  cursor: () => AgentJournalCursor
  readSince: (cursor: AgentJournalCursor) => JournalReadSince
  item: (itemId: string) => AgentJournalRenderItem | null
  agent: string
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

/** One proven stretch: from `at`, the journal's rows were the named agent's, or nobody's
 *  provably (`null` after an ambiguous transition). */
type ProvenSegment = { at: AgentJournalPosition; agent: string | null }

type JournalTraceState = {
  sessionId: string
  /** Weak: an ungranted or closed chat's journal is never kept alive by this producer. */
  journalRef: WeakRef<ObservedJournal>
  collection: string | null
  epoch: string | null
  cursor: AgentJournalCursor | null
  lineage: JournalLineage | null
  /** Revisions present when the collection opened (or last snapshot pass), by item ID. */
  seeded: Map<string, number>
  /** Items created under this collection's sight; only they may be re-offered on revision. */
  live: Set<string>
  segments: ProvenSegment[]
  /** Rows before this fork boundary were copied from a parent chat: never this grant's. */
  copiedBoundary: AgentJournalPosition | null
  switchIds: Set<string>
  running: boolean
  dirty: boolean
  runId: number
  drain: Promise<void> | null
}

/** Bounds tracked chats; an evicted chat simply reads from its start again under a grant. */
const MAX_TRACKED_CHATS = 256
/** Bounds seeded/live bookkeeping per chat. Past it, captured state resets and a snapshot
 *  pass re-seeds (Observe still deduplicates by event ID and revision). */
const MAX_SEEDED = 16_384
const START: AgentJournalPosition = { sequence: 0, index: 0 }

function isRefusal(error: unknown): boolean {
  return error instanceof TraceObservationError && error.refusal !== 'storage_unavailable'
}

function switchOf(item: AgentJournalRenderItem): AgentJournalSwitchItem | null {
  return item.body.kind === 'switch' ? item.body : null
}

/** Stretches a whole journal proves: the creating agent, then each switch item's toAgent,
 *  with a mismatched fromAgent leaving the stretch unproven rather than guessed. */
function buildSegments(
  items: readonly AgentJournalRenderItem[],
  journalAgent: string
): {
  segments: ProvenSegment[]
  copiedBoundary: AgentJournalPosition | null
  switchIds: Set<string>
} {
  const switches = items.filter((item) => switchOf(item) !== null).sort(compareAgentJournalItems)
  const first = switches[0] ? switchOf(switches[0]) : null
  const opening =
    first && first.origin !== 'fork' && first.fromAgent !== journalAgent ? null : journalAgent
  const segments: ProvenSegment[] = [{ at: START, agent: opening }]
  const switchIds = new Set<string>()
  let copiedBoundary: AgentJournalPosition | null = null
  for (const item of switches) {
    const body = switchOf(item)
    if (!body) {
      continue
    }
    switchIds.add(item.itemId)
    const at = agentJournalItemPosition(item)
    if (body.origin === 'fork' && copiedBoundary === null) {
      copiedBoundary = at
    }
    const previous = segments.at(-1)?.agent ?? null
    segments.push({ at, agent: previous === body.fromAgent ? body.toAgent : null })
  }
  return { segments, copiedBoundary, switchIds }
}

function provenAgentAt(state: JournalTraceState, position: AgentJournalPosition): string | null {
  if (state.copiedBoundary && compareAgentJournalPositions(position, state.copiedBoundary) < 0) {
    return null
  }
  let agent: string | null = null
  for (const segment of state.segments) {
    if (compareAgentJournalPositions(position, segment.at) < 0) {
      break
    }
    agent = segment.agent
  }
  return agent
}

/** Exactly the grant's own stretch: proven agent matches, with switch items at its boundary
 *  kept as transition evidence. Other, ambiguous, copied and unsupported rows never pass. */
function ownItems(
  state: JournalTraceState,
  items: readonly AgentJournalRenderItem[],
  grantAgent: string
): AgentJournalRenderItem[] {
  return items.filter((item) => {
    const sw = switchOf(item)
    if (sw) {
      return sw.fromAgent === grantAgent || sw.toAgent === grantAgent
    }
    return provenAgentAt(state, agentJournalItemPosition(item)) === grantAgent
  })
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
  const sessions = new Map<string, JournalTraceState>()
  const byJournal = new WeakMap<ObservedJournal, JournalTraceState>()

  const freshState = (sessionId: string, journal: ObservedJournal): JournalTraceState => ({
    sessionId,
    journalRef: new WeakRef(journal),
    collection: null,
    epoch: null,
    cursor: null,
    lineage: null,
    seeded: new Map(),
    live: new Set(),
    segments: [],
    copiedBoundary: null,
    switchIds: new Set(),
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
    state.seeded = new Map()
    state.live = new Set()
    state.segments = []
    state.copiedBoundary = null
    state.switchIds = new Set()
  }

  const evictOverflow = (): void => {
    while (sessions.size > MAX_TRACKED_CHATS) {
      const oldest = sessions.keys().next().value
      if (oldest === undefined) {
        break
      }
      const gone = sessions.get(oldest)
      sessions.delete(oldest)
      const journal = gone?.journalRef.deref()
      if (gone && journal) {
        byJournal.delete(journal)
      }
    }
  }

  const stateFor = (sessionId: string, journal: ObservedJournal): JournalTraceState => {
    const held = byJournal.get(journal)
    if (held && held.sessionId === sessionId) {
      sessions.delete(sessionId)
      sessions.set(sessionId, held)
      return held
    }
    const state = freshState(sessionId, journal)
    byJournal.set(journal, state)
    sessions.set(sessionId, state)
    evictOverflow()
    return state
  }

  const collect = async (
    sessionId: string,
    state: JournalTraceState,
    runId: number
  ): Promise<void> => {
    const journal = state.journalRef.deref()
    if (!journal) {
      sessions.delete(sessionId)
      return
    }
    const current = (): boolean =>
      sessions.get(sessionId) === state &&
      state.runId === runId &&
      state.journalRef.deref() === journal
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
    if (!current() || !sameTraceSession(first, sources.record(sessionId))) {
      clearCaptured(state)
      return
    }
    const { collection, scope } = opening
    const grantAgent = first.provider
    if (state.collection !== collection) {
      state.collection = collection
      state.cursor = null
      state.lineage = null
      state.seeded = new Map()
      state.live = new Set()
      state.segments = []
      state.copiedBoundary = null
      state.switchIds = new Set()
      state.epoch = null
    }

    let candidates: AgentJournalRenderItem[]
    let afterCursor: AgentJournalCursor
    let snapshotItems: readonly AgentJournalRenderItem[] | null = null
    const tail = state.cursor ? journal.readSince(state.cursor) : null
    if (tail?.ok) {
      afterCursor = tail.cursor
      const touched = touchedItemIds(tail)
        .map((itemId) => journal.item(itemId))
        .filter((item): item is AgentJournalRenderItem => item !== null)
      // A switch landing in this tail extends the proven stretches before filtering.
      for (const item of touched) {
        const sw = switchOf(item)
        if (!sw || state.switchIds.has(item.itemId)) {
          continue
        }
        state.switchIds.add(item.itemId)
        if (sw.origin === 'fork' && state.copiedBoundary === null) {
          state.copiedBoundary = agentJournalItemPosition(item)
        }
        const at = agentJournalItemPosition(item)
        const previous = provenAgentAt(state, at)
        state.segments.push({ at, agent: previous === sw.fromAgent ? sw.toAgent : null })
      }
      candidates = touched.filter(
        (item) =>
          state.seeded.get(item.itemId) !== item.revision &&
          (!state.seeded.has(item.itemId) || state.live.has(item.itemId))
      )
    } else {
      // First grant, a changed collection, or a cursor the journal can no longer resume from:
      // one snapshot pass to (re)prove stretches and seed consent-time revisions. Rows that
      // existed at seeding are offered now only inside this pass and, after it, only if live;
      // a later revision of a pre-grant row therefore never resurrects it under this grant.
      if (tail) {
        state.lineage = null
      }
      const snapshot = journal.snapshot()
      snapshotItems = snapshot.items
      afterCursor = snapshot.cursor
      const built = buildSegments(snapshot.items, journal.agent)
      state.segments = built.segments
      state.copiedBoundary = built.copiedBoundary
      state.switchIds = built.switchIds
      candidates = snapshot.items.filter(
        (item) =>
          state.seeded.get(item.itemId) !== item.revision &&
          (!state.seeded.has(item.itemId) || state.live.has(item.itemId))
      )
    }
    const items = ownItems(state, candidates, grantAgent)
    if (items.length === 0) {
      state.cursor = afterCursor
      state.epoch = afterCursor.epoch
      if (snapshotItems && snapshotItems.length <= MAX_SEEDED) {
        state.seeded = new Map(snapshotItems.map((item) => [item.itemId, item.revision]))
      }
      return
    }
    // Rows are read; confirm the chat is still the one whose grant opened them.
    if (!current() || !sameTraceSession(first, sources.record(sessionId))) {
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
        history: lineage ? { from: 'lineage', lineage } : { from: 'start', agent: grantAgent }
      })
      lineage = read.lineage
      for (let at = 0; at < read.events.length; at += TRAJECTORY_BATCH_LIMIT) {
        if (!current() || !sameTraceSession(first, sources.record(sessionId))) {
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
    for (const item of items) {
      state.live.add(item.itemId)
    }
    if (snapshotItems) {
      state.seeded =
        snapshotItems.length <= MAX_SEEDED
          ? new Map(snapshotItems.map((item) => [item.itemId, item.revision]))
          : new Map()
      if (snapshotItems.length > MAX_SEEDED) {
        state.live = new Set()
      }
    } else {
      for (const item of candidates) {
        state.seeded.set(item.itemId, item.revision)
      }
      if (state.seeded.size > MAX_SEEDED) {
        clearCaptured(state)
        state.collection = collection
      }
    }
  }

  const drain = async (sessionId: string, state: JournalTraceState): Promise<void> => {
    try {
      while (state.dirty && sessions.get(sessionId) === state) {
        state.dirty = false
        const runId = state.runId + 1
        state.runId = runId
        try {
          await collect(sessionId, state, runId)
        } catch (error) {
          clearCaptured(state)
          if (!isRefusal(error)) {
            // Storage failed mid-batch: offer again from a snapshot pass on the next commit
            // rather than advance past events nobody kept. Only the failure's name is logged.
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
    await sessions.get(sessionId)?.drain
  }
  return observe
}
