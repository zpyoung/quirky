// Makes ordinary Codex and Claude chats producers of Observe: journal commits under an
// explicit per-agent/project grant are adapted incrementally and ingested. Only rows whose
// host-proven stretch belongs to the grant agent and whose immutable creation falls after
// the collection boundary are ever offered; commits coalesce into one bounded re-read per
// drain, and no live journal is retained for an ungranted chat.

import {
  TRAJECTORY_BATCH_LIMIT,
  TRAJECTORY_CAPABILITIES
} from '../../packages/plugin-sdk/trajectory'
import { isRootAgentJournalItem } from '../../shared/agent-session-journal-producer'
import type {
  AgentJournalCursor,
  AgentJournalRenderItem,
  AgentJournalSnapshot
} from '../../shared/agent-session-journal-types'
import {
  readJournalLineage,
  readJournalTrajectory
} from '../../shared/agent-trajectory/journal-trajectory'
import {
  JOURNAL_TRAJECTORY_AGENTS,
  type JournalLineage,
  type JournalTrajectoryInput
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

type JournalTraceState = {
  sessionId: string
  /** Weak: an ungranted or closed chat's journal is never kept alive by this producer. */
  journalRef: WeakRef<ObservedJournal>
  collection: string | null
  cursor: AgentJournalCursor | null
  /** Creation boundary for this collection: only items created after it (in its epoch)
   *  are eligible, whatever later revisions or ingest attempts made of older rows. */
  boundary: AgentJournalCursor | null
  /** Head at the previous observe, and the boundary candidate frozen from it. */
  lastCursor: AgentJournalCursor | null
  boundaryCandidate: AgentJournalCursor | null
  /** Where the adapter places every row read so far, whoever's it is. */
  lineage: JournalLineage | null
  running: boolean
  dirty: boolean
  runId: number
  drain: Promise<void> | null
}

/** Bounds tracked chats; an evicted chat simply reads from its start again under a grant. */
const MAX_TRACKED_CHATS = 256

function isRefusal(error: unknown): boolean {
  return error instanceof TraceObservationError && error.refusal !== 'storage_unavailable'
}

function isForkBoundary(item: AgentJournalRenderItem): boolean {
  return isRootAgentJournalItem(item) && item.body.kind === 'switch' && item.body.origin === 'fork'
}

/** A forked chat's copied head, which a fork of a fork ends at its own, last fork row. A chat the
 *  provider copied marks no end: its copied rows all predate the collection boundary. */
function forkOf(items: readonly AgentJournalRenderItem[]): JournalTrajectoryInput['fork'] {
  const boundary = items.findLast(isForkBoundary)
  const isForked = items.some(({ body }) => body.kind === 'fork' && !body.freshStart)
  return boundary || isForked
    ? { parent: null, copiedThrough: boundary?.itemId ?? null }
    : undefined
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
    cursor: null,
    boundary: null,
    lastCursor: null,
    boundaryCandidate: null,
    lineage: null,
    running: false,
    dirty: false,
    runId: 0,
    drain: null
  })

  const clearCaptured = (state: JournalTraceState): void => {
    state.collection = null
    state.cursor = null
    state.boundary = null
    state.boundaryCandidate = null
    state.lineage = null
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
    // Consume the observe-time candidate locally across this admission's reset: it was
    // frozen from the pre-commit head of the current ungranted period, and clearCaptured
    // below must not kill it. Refusals and epoch mismatches still discard it (below and
    // in the drain catch), so a regrant never inherits a prior grant's candidate.
    const candidate = state.boundaryCandidate
    if (state.collection !== collection) {
      clearCaptured(state)
      state.collection = collection
    }
    // The collection boundary is the journal tail at first sight under this grant, by
    // immutable creation sequence. It is captured here, before any read in this pass, and
    // re-based only on a collection change or an epoch change — never widened by storage
    // size, restart, resubscribe or a later revision of an older row.
    const head = journal.cursor()
    if (!state.boundary || state.boundary.epoch !== head.epoch) {
      // The candidate froze at observe time (the previous commit's head), so rows the
      // first granted commit itself created fall after it and collect on that commit.
      state.boundary = candidate && candidate.epoch === head.epoch ? candidate : head
    }
    state.boundaryCandidate = null
    const boundary = state.boundary
    const eligible = (item: AgentJournalRenderItem): boolean => item.sequence > boundary.sequence

    const placedBy = {
      project: scope.project,
      host: scope.host,
      session: scope.session,
      run: scope.session
    }
    const tail = state.cursor ? journal.readSince(state.cursor) : null
    const touchedIds = tail?.ok ? touchedItemIds(tail) : []
    let rows = touchedIds
      .map((itemId) => journal.item(itemId))
      .filter((item): item is AgentJournalRenderItem => item !== null)
    let afterCursor: AgentJournalCursor
    let lineage: JournalLineage
    if (tail?.ok && state.lineage && !rows.some(isForkBoundary)) {
      afterCursor = tail.cursor
      const held = new Set(rows.map(({ itemId }) => itemId))
      lineage = readJournalLineage({
        scope: placedBy,
        epoch: afterCursor.epoch,
        items: rows,
        history: { from: 'lineage', lineage: state.lineage },
        removed: touchedIds.filter((itemId) => !held.has(itemId))
      })
    } else {
      // First grant, a changed collection, or a cursor the journal can no longer resume
      // from: one snapshot pass to (re)place every row. Eligibility still keys on the
      // creation boundary above, so a snapshot pass after a reset offers only rows
      // created since the boundary — never the journal's whole history again.
      const snapshot = journal.snapshot()
      afterCursor = snapshot.cursor
      rows = snapshot.items
      lineage = readJournalLineage({
        scope: placedBy,
        epoch: afterCursor.epoch,
        items: rows,
        history: { from: 'start', agent: journal.agent },
        fork: forkOf(rows)
      })
    }

    let pending = rows.filter(eligible)
    while (pending.length > 0) {
      const read = readJournalTrajectory({
        scope: placedBy,
        epoch: afterCursor.epoch,
        items: pending,
        history: { from: 'lineage', lineage },
        // The other agents' stretches belong to their own grants.
        coveredAgents: JOURNAL_TRAJECTORY_AGENTS.filter((agent) => agent !== grantAgent)
      })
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
    state.cursor = afterCursor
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
            // Storage failed mid-batch: the next commit re-proves stretches and re-bases
            // the boundary rather than advancing past events nobody kept. Only the
            // failure's name is logged.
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
    // Synchronous path stays metadata-only (one cursor read) and can never throw into
    // the chat's commit delivery, whatever the journal or logger does.
    try {
      const state = stateFor(sessionId, journal)
      const head = journal.cursor()
      if (!state.boundary && !state.boundaryCandidate) {
        state.boundaryCandidate = state.lastCursor ?? head
      }
      state.lastCursor = head
      state.dirty = true
      if (state.running) {
        return
      }
      state.running = true
      state.drain = drain(sessionId, state).catch((error: unknown) => {
        sources.log?.(`Quirky could not record a chat in Observe (${failureName(error)})`)
      })
    } catch (error) {
      sources.log?.(`Quirky could not record a chat in Observe (${failureName(error)})`)
    }
  }
  observe.settled = async (sessionId) => {
    await sessions.get(sessionId)?.drain
  }
  return observe
}
