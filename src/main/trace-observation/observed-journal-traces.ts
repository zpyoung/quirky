// Makes ordinary Codex and Claude chats producers of Observe: journal commits under an
// explicit per-agent/project grant are adapted incrementally and ingested. Only rows whose
// host-proven stretch belongs to the grant agent and whose immutable creation falls after
// the collection boundary are ever offered; commits coalesce into one bounded re-read per
// drain, and no live journal is retained for an ungranted chat.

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
  type JournalHistory,
  type JournalLineage
} from '../../shared/agent-trajectory/journal-trajectory-types'
import { journalLifecycleMutationItemId } from '../native-chat/agent-session-journal/journal-lifecycle-mutation'
import type { JournalReadSince } from '../native-chat/agent-session-journal/journal-store-contracts'
import { fingerprintToken } from '../../shared/agent-trajectory/trajectory-token'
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
type ProvenSegment = {
  key: string
  at: AgentJournalPosition
  agent: string | null
  segment: string | null
  fork: boolean
}

type JournalTraceState = {
  sessionId: string
  /** Weak: an ungranted or closed chat's journal is never kept alive by this producer. */
  journalRef: WeakRef<ObservedJournal>
  collection: string | null
  epoch: string | null
  cursor: AgentJournalCursor | null
  /** Creation boundary for this collection: only items created after it (in its epoch)
   *  are eligible, whatever later revisions or ingest attempts made of older rows. */
  boundary: AgentJournalCursor | null
  /** Head at the previous observe, and the boundary candidate frozen from it. */
  lastCursor: AgentJournalCursor | null
  boundaryCandidate: AgentJournalCursor | null
  lineage: JournalLineage | null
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
/** Bounds proven-switch bookkeeping; past it, captured state resets and the next snapshot
 *  pass re-proves stretches and re-bases the boundary (a conservative gap, never a rescan
 *  widening eligibility). */
const MAX_SEGMENTS = 512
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
  const segments: ProvenSegment[] = [
    { key: 'start', at: START, agent: opening, segment: null, fork: false }
  ]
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
    segments.push({
      key: item.itemId,
      at,
      agent: previous === body.fromAgent ? body.toAgent : null,
      segment: body.toSegmentId,
      fork: body.origin === 'fork'
    })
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
    boundary: null,
    lastCursor: null,
    boundaryCandidate: null,
    lineage: null,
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
    state.boundary = null
    state.boundaryCandidate = null
    state.lineage = null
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

    let candidates: AgentJournalRenderItem[]
    let afterCursor: AgentJournalCursor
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
        state.segments.push({
          key: item.itemId,
          at,
          agent: previous === sw.fromAgent ? sw.toAgent : null,
          segment: sw.toSegmentId,
          fork: sw.origin === 'fork'
        })
      }
      candidates = touched.filter(eligible)
    } else {
      // First grant, a changed collection, or a cursor the journal can no longer resume
      // from: one snapshot pass to (re)prove stretches. Eligibility still keys on the
      // creation boundary above, so a snapshot pass after a reset offers only rows
      // created since the boundary — never the journal's whole history again.
      if (tail) {
        state.lineage = null
      }
      const snapshot = journal.snapshot()
      afterCursor = snapshot.cursor
      const built = buildSegments(snapshot.items, journal.agent)
      state.segments = built.segments
      state.copiedBoundary = built.copiedBoundary
      state.switchIds = built.switchIds
      candidates = snapshot.items.filter(eligible)
    }
    const items = ownItems(state, candidates, grantAgent)
    if (items.length === 0) {
      state.cursor = afterCursor
      state.epoch = afterCursor.epoch
      return
    }
    // Rows are read; confirm the chat is still the one whose grant opened them.
    if (!current() || !sameTraceSession(first, sources.record(sessionId))) {
      clearCaptured(state)
      return
    }

    // Seed the adapter from proven evidence: `start` only when the opening stretch is
    // provably this grant's (or the journal was forked into it, its copied head already
    // filtered out producer-side); a mid-journal switch-in starts `unknown`, so the
    // opening stretch can never relabel another provider's rows or drop post-switch work.
    const openingAgent = state.segments[0]?.agent ?? null
    let grantSegment = -1
    state.segments.forEach((segment, index) => {
      if (segment.agent === grantAgent) {
        grantSegment = index
      }
    })
    const grantStretch = grantSegment > 0 ? state.segments[grantSegment] : null
    const switchOffered = grantStretch
      ? items.some((item) => item.itemId === grantStretch.key)
      : false
    // A switch-in whose switch row itself predates the boundary carries only sanitized
    // placement metadata into the adapter: segment keys, agents and the attempt the
    // adapter derives for that transition — no pre-grant payload is re-offered and no
    // launch is fabricated; the stretch is placed from the first granted row on.
    const history: JournalHistory =
      grantStretch && !switchOffered
        ? {
            from: 'lineage',
            lineage: {
              epoch: afterCursor.epoch,
              rewinds: 0,
              through: grantStretch.at,
              stretches: state.segments.slice(0, grantSegment + 1).map((segment, index) => ({
                key: segment.key,
                from: segment.at,
                agent: segment.agent,
                attempt:
                  index === grantSegment
                    ? fingerprintToken('attempt', scope.session, segment.key, segment.segment ?? '')
                    : null,
                segment: segment.segment,
                copied: false
              }))
            }
          }
        : openingAgent === grantAgent || (grantStretch?.fork ?? false)
          ? { from: 'start', agent: grantAgent }
          : { from: 'unknown', agent: grantAgent }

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
        history: lineage ? { from: 'lineage', lineage } : history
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
    if (state.segments.length > MAX_SEGMENTS) {
      clearCaptured(state)
      state.collection = collection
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
