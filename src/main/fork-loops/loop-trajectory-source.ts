// The production trajectoryFindings provider for loops: granted, host-collected trajectory
// events for the sessions this host itself proved ran the loop's attempts, derived under the
// loop's own matcher scope. Every link is host-derived: attempt to operation, operation to the
// budget ledger's session source, source to a provider handle on a durable session record,
// record to its granted collection. A caller-supplied id proves nothing; a missing or revoked
// link answers unavailable (null), and recorded-attempt signals are unaffected. Events carry no
// objective revision in live capture, so window membership is proven by session provenance plus
// the recorded attempt time window, never by a field an agent supplied.
import type { BudgetState } from '../../packages/plugin-sdk/budget-reservations'
import { isTrajectoryUnknown, type TrajectoryEvent } from '../../packages/plugin-sdk/trajectory'
import { attemptName } from '../../shared/fork-loops/loop-checkpoint'
import type { LoopAttempt } from '../../shared/fork-loops/loop-attempt'
import { loopMatcherScope } from '../../shared/fork-loops/loop-progress-matcher'
import {
  trajectoryProgressFindings,
  type TrajectoryAttemptParts
} from '../../shared/fork-loops/loop-trajectory-progress'
import type { AgentSessionRecord } from '../../shared/agent-session-record'
import type { AgentSessionRecordReader } from '../runtime/orchestration/structured-session-lineage'
import type { CollectedTrace } from '../trace-observation/collected-trace-events'
import type { TraceObservationService } from '../trace-observation/trace-observation-service'
import type { StoredLoop } from './loop-database'
import type { LoopDriverDeps } from './loop-driver-types'

export type LoopTrajectorySourceDeps = {
  traceObservation: () => TraceObservationService | undefined
  recordStore: () => AgentSessionRecordReader | null
  loopOf: (loopId: string) => StoredLoop | null
  attemptsOf: (loopId: string) => readonly LoopAttempt[]
  budgetStateOf: (loop: StoredLoop) => BudgetState | null
}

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

function recordFor(
  store: AgentSessionRecordReader,
  session: SessionKey
): AgentSessionRecord | null {
  for (const record of store.listRecords()) {
    if (
      record.providerHandleChain.some(
        (link) => link.handle.nativeId === session.nativeId && link.handle.agent === session.agent
      )
    ) {
      return record
    }
  }
  return null
}

function recordCallerOf(record: AgentSessionRecord): {
  sessionId: string
  provider: string
  location: AgentSessionRecord['location']
} {
  return { sessionId: record.sessionId, provider: record.provider, location: record.location }
}

function atOf(event: TrajectoryEvent): number | null {
  if (isTrajectoryUnknown(event.observedAt)) {
    return null
  }
  const parsed = Date.parse(event.observedAt)
  return Number.isFinite(parsed) ? parsed : null
}

/**
 * The opt-in provider wired into LoopDriverDeps at registration. Returns matcher findings
 * derived from granted events of sessions proven for this exact loop window, or null when
 * the trace service, record store, ledger association or grant cannot prove any session.
 * A session whose grant was revoked answers through its collection refusing, so revocation
 * takes its evidence out of the next call; other proven sessions are unaffected.
 */
export function createLoopTrajectoryFindings(
  deps: LoopTrajectorySourceDeps
): NonNullable<LoopDriverDeps['trajectoryFindings']> {
  return async ({ loopId, objectiveRevision, queueItemId }) => {
    const service = deps.traceObservation()
    const store = deps.recordStore()
    const loop = deps.loopOf(loopId)
    if (!service || !store || !loop || !loop.objective) {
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
    // Session keys each recorded attempt was charged from, the host's own ledger having
    // bound them when the attempt ran. No key, no proved session for that attempt.
    const sessionsByAttempt = new Map<string, SessionKey[]>()
    const attemptsBySession = new Map<string, LoopAttempt[]>()
    for (const attempt of attempts) {
      const sessions = sourceSessionsOf(attempt, state)
      if (sessions.length === 0) {
        continue
      }
      sessionsByAttempt.set(attemptName(attempt), sessions)
      for (const session of sessions) {
        const key = keyOf(session)
        attemptsBySession.set(key, [...(attemptsBySession.get(key) ?? []), attempt])
      }
    }
    if (sessionsByAttempt.size === 0) {
      return null
    }
    // One granted collection read per distinct proved record. A refusal (revoked, closed,
    // storage unavailable) excludes only that record; no readable record means unavailable.
    const collectedBySession = new Map<string, CollectedTrace>()
    const recordBySession = new Map<string, AgentSessionRecord>()
    for (const sessions of sessionsByAttempt.values()) {
      for (const session of sessions) {
        const key = keyOf(session)
        if (recordBySession.has(key)) {
          continue
        }
        const record = recordFor(store, session)
        if (!record) {
          continue
        }
        recordBySession.set(key, record)
        try {
          collectedBySession.set(key, await service.collectedOfChat(recordCallerOf(record)))
        } catch {
          recordBySession.delete(key)
        }
      }
    }
    if (collectedBySession.size === 0) {
      return null
    }
    const events: TrajectoryEvent[] = []
    const sessionHandleByKey = new Map<string, string>()
    for (const [key, collected] of collectedBySession) {
      if (collected.session !== null) {
        sessionHandleByKey.set(key, collected.session)
      }
      events.push(...collected.events)
    }
    if (events.length === 0) {
      return []
    }
    // A trajectory attempt joins a loop attempt only when its session is proved for that
    // attempt and its earliest event falls inside exactly one recorded attempt window.
    const firstAtByTrajectoryAttempt = new Map<string, number | null>()
    for (const event of events) {
      const key = `${event.scope.session}\n${event.scope.attempt}`
      const at = atOf(event)
      const held = firstAtByTrajectoryAttempt.get(key)
      if (held === undefined || (at !== null && (held === null || at < held))) {
        firstAtByTrajectoryAttempt.set(key, at)
      }
    }
    const nameByTrajectoryAttempt = new Map<string, string>()
    for (const key of collectedBySession.keys()) {
      const handle = sessionHandleByKey.get(key)
      const candidates = attemptsBySession.get(key) ?? []
      if (handle === undefined || candidates.length === 0) {
        continue
      }
      for (const [trajectoryKey, firstAt] of firstAtByTrajectoryAttempt) {
        if (!trajectoryKey.startsWith(`${handle}\n`) || firstAt === null) {
          continue
        }
        const inside = candidates.filter(
          (attempt) =>
            attempt.time.startedAt <= firstAt &&
            (attempt.time.endedAt <= 0 || firstAt <= attempt.time.endedAt)
        )
        if (inside.length === 1) {
          nameByTrajectoryAttempt.set(trajectoryKey, attemptName(inside[0]))
        }
      }
    }
    const binding = {
      scope: loopMatcherScope(loopId, objectiveRevision, queueItemId),
      attemptOf: (parts: TrajectoryAttemptParts): string | null =>
        nameByTrajectoryAttempt.get(`${parts.session}\n${parts.attempt}`) ?? null
    }
    return trajectoryProgressFindings(events, binding).findings
  }
}
