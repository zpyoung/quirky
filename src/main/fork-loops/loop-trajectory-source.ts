// The production trajectoryFindings provider for loops: granted, host-collected trajectory
// events for the sessions this host itself proved ran the loop's attempts, derived under the
// loop's own matcher scope. Opt-in is double: the loop must carry referee advice, and every
// collection read is admitted by the person's Observe grant for that project and agent, so a
// session nobody opted in proves nothing. Every link is host-derived and indexed once per
// call: attempt to operation, operation to the budget ledger's session source, source to a
// provider handle that exactly one durable session record in the loop's own workspace holds,
// record to its granted collection. Ambiguous handles, other workspaces, mismatched scopes
// and unproved joins answer unavailable or are dropped before matching; consent and live
// identity are revalidated after the async reads, before any event is used.
import type { BudgetState } from '../../packages/plugin-sdk/budget-reservations'
import { isTrajectoryUnknown, type TrajectoryEvent } from '../../packages/plugin-sdk/trajectory'
import { attemptName } from '../../shared/fork-loops/loop-checkpoint'
import { CHECK_DELTA_BY_DISPOSITION, type LoopAttempt } from '../../shared/fork-loops/loop-attempt'
import { loopMatcherScope } from '../../shared/fork-loops/loop-progress-matcher'
import { trajectoryProgressFindings } from '../../shared/fork-loops/loop-trajectory-progress'
import type { AgentSessionRecord } from '../../shared/agent-session-record'
import { rawWorkspaceId } from '../plugins/plugin-session-workspaces'
import type { AgentSessionRecordReader } from '../runtime/orchestration/structured-session-lineage'
import type { CollectedTrace } from '../trace-observation/collected-trace-events'
import type { TraceObservationService } from '../trace-observation/trace-observation-service'
import type { TraceObservationScope } from '../../shared/trace-observation'
import {
  placeTraceSession,
  type TraceProjectCatalog,
  type TraceSessionPlace
} from '../trace-observation/trace-session-scope'
import type { StoredLoop } from './loop-database'
import type { LoopDriverDeps } from './loop-driver-types'

export type LoopTrajectorySourceDeps = {
  traceObservation: () => TraceObservationService | undefined
  recordStore: () => AgentSessionRecordReader | null
  catalog: () => Promise<TraceProjectCatalog>
  loopOf: (loopId: string) => StoredLoop | null
  attemptsOf: (loopId: string) => readonly LoopAttempt[]
  budgetStateOf: (loop: StoredLoop) => BudgetState | null
}

const MAX_RECORDS_INDEXED = 4096
const MAX_SESSIONS_READ = 64
const MAX_EVENTS_READ = 20_000

type SessionKey = { agent: string; nativeId: string }

const keyOf = (session: SessionKey): string => `${session.agent}\n${session.nativeId}`

function sourceSessionsOf(attempt: LoopAttempt, state: BudgetState): SessionKey[] {
  const found: SessionKey[] = []
  for (const opId of attempt.cost.operationIds) {
    const readings = state.operations[opId]?.readings ?? {}
    for (const sourceKey of Object.keys(readings)) {
      const separator = sourceKey.indexOf(':')
      if (separator <= 0) {
        continue
      }
      const agent = sourceKey.slice(0, separator)
      const nativeId = sourceKey.slice(separator + 1)
      if (agent === 'call' || nativeId === '') {
        continue
      }
      if (!found.some((session) => session.agent === agent && session.nativeId === nativeId)) {
        found.push({ agent, nativeId })
      }
    }
  }
  return found
}

function wasRevoked(collected: CollectedTrace): boolean {
  return Object.hasOwn(collected, 'revoked') && Reflect.get(collected, 'revoked') === true
}

type ScopeParts = {
  project: string
  host: string
  session: string
  run: string
  attempt: string
}

/** Full identity of one trajectory attempt; shared session or attempt ids never join. */
function tupleKeyOf(parts: ScopeParts): string {
  return JSON.stringify([parts.project, parts.host, parts.session, parts.run, parts.attempt])
}

function atOf(event: TrajectoryEvent): number | null {
  if (isTrajectoryUnknown(event.observedAt)) {
    return null
  }
  const parsed = Date.parse(event.observedAt)
  return Number.isFinite(parsed) ? parsed : null
}

type RecordIndex = {
  /** The one record in the loop workspace holding each handle, absent when ambiguous or foreign. */
  byHandle: ReadonlyMap<string, AgentSessionRecord>
  placeOf: ReadonlyMap<string, TraceSessionPlace>
  catalog: TraceProjectCatalog
}

/**
 * Indexes durable session records once for this call. A handle resolves only when exactly
 * one record in the loop's own workspace holds it; the same native id in another workspace
 * is a different session, and two records in this workspace claiming one handle decline it.
 */
async function indexRecords(
  deps: LoopTrajectorySourceDeps,
  store: AgentSessionRecordReader,
  loopWorkspace: string
): Promise<RecordIndex | null> {
  const records = store.listRecords()
  if (records.length > MAX_RECORDS_INDEXED) {
    return null
  }
  const catalog = await deps.catalog()
  const byHandle = new Map<string, AgentSessionRecord>()
  const claimed = new Set<string>()
  const placeOf = new Map<string, TraceSessionPlace>()
  for (const record of records) {
    const place = placeTraceSession(record, catalog)
    if (!place || place.workspace !== loopWorkspace) {
      continue
    }
    placeOf.set(record.sessionId, place)
    for (const link of record.providerHandleChain) {
      const key = keyOf({ agent: link.handle.agent, nativeId: link.handle.nativeId })
      const held = byHandle.get(key)
      if (held && held.sessionId !== record.sessionId) {
        byHandle.delete(key)
        claimed.add(key)
      } else if (!claimed.has(key)) {
        byHandle.set(key, record)
      }
    }
  }
  return { byHandle, placeOf, catalog }
}

function recordCallerOf(record: AgentSessionRecord): {
  sessionId: string
  provider: string
  location: AgentSessionRecord['location']
} {
  return { sessionId: record.sessionId, provider: record.provider, location: record.location }
}

function joinedCheckOf(attempt: LoopAttempt): {
  delta: 'improved' | 'unchanged' | 'worse' | 'unknown'
  waiting: boolean
} {
  if (attempt.activity === 'waiting' || attempt.activity === 'healthy') {
    return { delta: 'unknown', waiting: true }
  }
  const unknown = { delta: 'unknown', waiting: false } as const
  if (attempt.activity === 'diagnosis') {
    return unknown
  }
  // A disposition alone proves nothing here: claim a delta only on the same host evidence
  // the attempt history requires — a measure definition plus decisive in-scope observations
  // from a stable host check or measurement (never agent-claimed, judged or noisy readings).
  const { measureDefinition } = attempt.scope
  const { observations, measurement, delta: recorded } = attempt.verified
  const host = observations.filter(
    (observation) =>
      observation.source === 'check' ||
      observation.source === 'measure' ||
      observation.source === 'constraint'
  )
  if (
    measureDefinition === null ||
    host.length === 0 ||
    host.some(
      (observation) => observation.outcome === 'unknown' || observation.reliability === 'noisy'
    )
  ) {
    return unknown
  }
  if (
    (measurement && (measurement.reliability === 'noisy' || !Number.isFinite(measurement.value))) ||
    (recorded &&
      (recorded.reliability === 'noisy' ||
        !Number.isFinite(recorded.value) ||
        (measurement !== null && recorded.unit !== measurement.unit)))
  ) {
    return unknown
  }
  const delta = CHECK_DELTA_BY_DISPOSITION[attempt.disposition] ?? 'unknown'
  if (delta === 'improved') {
    // Positive evidence only: a stable measurement that actually moved at least the minimum
    // change in matching units, or a named host check observed passing outright. A failed
    // constraint, an unchanged measurement or a missing delta proves no gain.
    let improving = false
    if (measurement !== null && recorded !== null) {
      const gain = measurement.better === 'down' ? -recorded.value : recorded.value
      improving = gain > 0 && gain >= measurement.minimumChange
    }
    const checks = host.filter((observation) => observation.source === 'check')
    const checkImprovement =
      checks.length > 0 && checks.every((observation) => observation.outcome === 'passed')
    if (!improving && !checkImprovement) {
      return unknown
    }
  }
  return { delta, waiting: false }
}

function insideWindow(attempt: LoopAttempt, at: number): boolean {
  return attempt.time.startedAt <= at && (attempt.time.endedAt <= 0 || at <= attempt.time.endedAt)
}

/**
 * The opt-in provider wired into LoopDriverDeps at registration. Returns matcher findings
 * derived from granted events of sessions proven for this exact loop window, or null when
 * referee advice is off, the trace service or record store is absent, no session can be
 * proved, a collection refuses or was revoked, or any scan exceeds its bound. Events reach
 * the matcher only after scope, session, objective and attempt-window filtering, so events
 * from another queue item, another objective, another run of the same session outside the
 * recorded windows, or an unproved precise join cannot influence any finding.
 */
export function createLoopTrajectoryFindings(
  deps: LoopTrajectorySourceDeps
): NonNullable<LoopDriverDeps['trajectoryFindings']> {
  return async ({ loopId, objectiveRevision, queueItemId }) => {
    const service = deps.traceObservation()
    const store = deps.recordStore()
    const loop = deps.loopOf(loopId)
    if (!service || !store || !loop || !loop.objective || !loop.config.referee) {
      return null
    }
    if (String(loop.objective.revision) !== objectiveRevision) {
      return null
    }
    const attempts = deps
      .attemptsOf(loopId)
      .filter(
        (attempt) =>
          attempt.scope.objectiveRevision === objectiveRevision &&
          attempt.scope.queueItemId === queueItemId
      )
    if (attempts.length === 0) {
      return null
    }
    const state = deps.budgetStateOf(loop)
    if (!state) {
      return null
    }
    const loopWorkspace = rawWorkspaceId(loop.worktreeId)
    const index = await indexRecords(deps, store, loopWorkspace)
    if (!index) {
      return null
    }
    const sessionsByAttempt = new Map<string, SessionKey[]>()
    const attemptsBySessionKey = new Map<string, LoopAttempt[]>()
    for (const attempt of attempts) {
      const sessions = sourceSessionsOf(attempt, state)
      if (sessions.length === 0) {
        continue
      }
      sessionsByAttempt.set(attemptName(attempt), sessions)
      for (const session of sessions) {
        const key = keyOf(session)
        attemptsBySessionKey.set(key, [...(attemptsBySessionKey.get(key) ?? []), attempt])
      }
    }
    if (sessionsByAttempt.size === 0) {
      return null
    }
    // One granted collection read per distinct proved record, however many attempts or
    // handles name it. A refusal excludes only that record.
    const recordBySessionId = new Map<string, AgentSessionRecord>()
    const keysByRecord = new Map<string, SessionKey[]>()
    for (const sessions of sessionsByAttempt.values()) {
      for (const session of sessions) {
        const record = index.byHandle.get(keyOf(session))
        if (!record) {
          continue
        }
        recordBySessionId.set(record.sessionId, record)
        const held = keysByRecord.get(record.sessionId) ?? []
        if (!held.some((candidate) => keyOf(candidate) === keyOf(session))) {
          held.push(session)
        }
        keysByRecord.set(record.sessionId, held)
      }
    }
    if (recordBySessionId.size === 0 || recordBySessionId.size > MAX_SESSIONS_READ) {
      return null
    }
    const collectedByRecord = new Map<string, CollectedTrace>()
    let eventsRead = 0
    for (const record of recordBySessionId.values()) {
      try {
        const collected = await service.collectedOfChat(recordCallerOf(record))
        if (wasRevoked(collected)) {
          continue
        }
        eventsRead += collected.events.length
        if (eventsRead > MAX_EVENTS_READ) {
          return null
        }
        collectedByRecord.set(record.sessionId, collected)
      } catch {
        // Revoked, closed or unavailable for this record only; absence is not evidence.
      }
    }
    if (collectedByRecord.size === 0) {
      return null
    }
    // Revalidate after the async reads, before any event is used. The loop's latest
    // objective, workspace and referee opt-in must still be the ones asked for; each used
    // attempt must still be recorded in this window with its original time span; each
    // record must still exist, still place into the loop workspace, and still hold its
    // handles; and each chat's grant must still be observing on an open collection. One
    // indexed scan and one catalog fetch serve the whole call: revalidation reads single
    // records by id, never a second full-store scan.
    const freshLoop = deps.loopOf(loopId)
    if (
      !freshLoop ||
      !freshLoop.objective ||
      String(freshLoop.objective.revision) !== objectiveRevision ||
      !freshLoop.config.referee ||
      rawWorkspaceId(freshLoop.worktreeId) !== loopWorkspace
    ) {
      return null
    }
    const freshByName = new Map(
      deps
        .attemptsOf(loopId)
        .filter(
          (attempt) =>
            attempt.scope.objectiveRevision === objectiveRevision &&
            attempt.scope.queueItemId === queueItemId
        )
        .map((attempt) => [attemptName(attempt), attempt])
    )
    const grantScopes = new Map<string, TraceObservationScope[] | null>()
    const grantStillLive = async (
      place: TraceSessionPlace,
      collection: string
    ): Promise<boolean> => {
      const grantKey = `${place.project}\n${place.agent}`
      let scopes = grantScopes.get(grantKey)
      if (scopes === undefined) {
        try {
          scopes = (await service.status(place.project)).scopes
        } catch {
          scopes = null
        }
        grantScopes.set(grantKey, scopes)
      }
      const scope = scopes?.find((candidate) => candidate.agent === place.agent)
      return (
        scope !== undefined &&
        scope.state === 'observing' &&
        (scope.workspaces === null || scope.workspaces.includes(place.workspace)) &&
        !scope.holdouts.includes(place.workspace) &&
        (scope.branches === null ||
          (place.branch !== null && scope.branches.includes(place.branch))) &&
        scope.collections.some((open) => open.id === collection && open.closedAt === null)
      )
    }
    const kept: TrajectoryEvent[] = []
    const joinedByAttempt = new Map<string, ReturnType<typeof joinedCheckOf>>()
    const joinedOnce = (attempt: LoopAttempt): ReturnType<typeof joinedCheckOf> => {
      const key = attemptName(attempt)
      const held = joinedByAttempt.get(key)
      if (held) {
        return held
      }
      const joined = joinedCheckOf(attempt)
      joinedByAttempt.set(key, joined)
      return joined
    }
    const bindingByTuple = new Map<
      string,
      { name: string; joined: ReturnType<typeof joinedCheckOf> }
    >()
    const ambiguous = new Set<string>()
    const scopes = new Set<string>()
    for (const [sessionId, collected] of collectedByRecord) {
      const keys = keysByRecord.get(sessionId) ?? []
      if (keys.length === 0 || collected.session === null) {
        continue
      }
      const freshRecord = store.getRecord(sessionId)
      if (!freshRecord) {
        continue
      }
      const freshPlace = placeTraceSession(freshRecord, index.catalog)
      if (!freshPlace || freshPlace.workspace !== loopWorkspace) {
        continue
      }
      const freshKeys = new Set(
        freshRecord.providerHandleChain.map((link) =>
          keyOf({ agent: link.handle.agent, nativeId: link.handle.nativeId })
        )
      )
      if (!keys.every((key) => freshKeys.has(keyOf(key)))) {
        continue
      }
      if (!(await grantStillLive(freshPlace, collected.collection))) {
        continue
      }
      const candidates = [
        ...new Set(keys.flatMap((key) => attemptsBySessionKey.get(keyOf(key)) ?? []))
      ].filter((attempt) => {
        const fresh = freshByName.get(attemptName(attempt))
        return (
          fresh !== undefined &&
          fresh.time.startedAt === attempt.time.startedAt &&
          fresh.time.endedAt === attempt.time.endedAt
        )
      })
      if (candidates.length === 0) {
        continue
      }
      const pairs = new Set(
        collected.events
          .filter((event) => event.scope.session === collected.session)
          .map((event) => `${event.scope.project}\n${event.scope.host}`)
      )
      if (pairs.size !== 1) {
        continue
      }
      scopes.add([...pairs][0])
      const handle = collected.session
      for (const event of collected.events) {
        if (event.scope.session !== handle) {
          continue
        }
        if (
          !isTrajectoryUnknown(event.scope.objectiveRevision) &&
          event.scope.objectiveRevision !== null &&
          event.scope.objectiveRevision !== objectiveRevision
        ) {
          continue
        }
        const at = atOf(event)
        if (at === null) {
          continue
        }
        const inside = candidates.filter((attempt) => insideWindow(attempt, at))
        if (inside.length !== 1) {
          continue
        }
        const trajectoryKey = tupleKeyOf(event.scope)
        if (ambiguous.has(trajectoryKey)) {
          continue
        }
        const name = attemptName(inside[0])
        const held = bindingByTuple.get(trajectoryKey)
        if (held !== undefined && held.name !== name) {
          // Ambiguity is sticky for the whole replay: one conflicting join poisons this
          // trajectory attempt, and no later event may relabel its earlier events.
          ambiguous.add(trajectoryKey)
          bindingByTuple.delete(trajectoryKey)
          continue
        }
        bindingByTuple.set(trajectoryKey, { name, joined: joinedOnce(inside[0]) })
        kept.push(event)
      }
    }
    if (kept.length === 0) {
      return []
    }
    if (scopes.size !== 1) {
      return null
    }
    const [project, host] = [...scopes][0].split('\n')
    const usable = kept.filter((event) => bindingByTuple.has(tupleKeyOf(event.scope)))
    if (usable.length === 0) {
      return []
    }
    return trajectoryProgressFindings(usable, {
      scope: loopMatcherScope(loopId, objectiveRevision, queueItemId),
      project,
      host,
      attemptBindingOf: (parts) => {
        const held = bindingByTuple.get(tupleKeyOf(parts))
        return held ? { name: held.name, ...held.joined } : null
      }
    }).findings
  }
}
