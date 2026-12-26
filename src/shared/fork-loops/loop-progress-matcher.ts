import type { AttemptHistory, AttemptHistoryEvent } from '../../packages/plugin-sdk/attempt-history'
import type {
  ProgressMatchEvent,
  ProgressMatchResult
} from '../../packages/plugin-sdk/progress-matcher'
import { matchProgressEvents } from '../../packages/plugin-sdk/progress-matcher'
import { sha256 } from '../sha256'
import type { LoopAttempt } from './loop-attempt'
import { outcomeOf } from './loop-attempt-progress'

function digest(value: string): string {
  return Array.from(sha256(new TextEncoder().encode(value)), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('')
}

const CHECK_DELTA = {
  advanced: 'improved',
  unchanged: 'unchanged',
  regressed: 'worse'
} as const

/**
 * The matcher scope one loop objective/queue window is judged under. Producers pass this
 * derivation to `refereeSignals` as the expected source scope; it is never taken from a
 * finding.
 */
export function loopMatcherScope(
  loopId: string,
  objectiveRevision: string,
  queueItemId: string | null
): string {
  return digest(JSON.stringify([loopId, objectiveRevision, queueItemId]))
}

function scopeOf(attempt: LoopAttempt): string {
  return loopMatcherScope(
    attempt.loopId,
    attempt.scope.objectiveRevision,
    attempt.scope.queueItemId
  )
}

function changeOf(attempt: LoopAttempt): boolean | null {
  const { changedPaths } = attempt.verified
  return changedPaths === null ? null : changedPaths > 0
}

/** An unchanged tree says nothing about which approach was tried, as in the loop signals. */
function approachOf(attempt: LoopAttempt): string | null {
  const { changedPaths, treeAfter } = attempt.verified
  return (changedPaths ?? 0) > 0 && treeAfter !== null ? digest(treeAfter) : null
}

function gapEvent(id: string): ProgressMatchEvent {
  return {
    id,
    kind: 'gap',
    scope: 'unknown',
    actor: 'host',
    at: null,
    attempt: null,
    input: null,
    command: null,
    approach: null,
    outcome: 'unknown',
    errorSignature: null,
    materialChange: null,
    checkDelta: 'unknown',
    costUsd: null,
    intent: null,
    phase: null
  }
}

function baseOf(attempt: LoopAttempt): ProgressMatchEvent {
  // Interrupted, crashed, stopped and unverified attempts were never judged, as in the signals.
  const judged = ['advanced', 'unchanged', 'regressed'].includes(attempt.disposition)
  const outcome = judged ? outcomeOf(attempt) : null
  return {
    id: `a${attempt.n}-${attempt.attempt}`,
    kind: 'check',
    scope: scopeOf(attempt),
    actor: 'agent',
    at:
      attempt.time.endedAt > 0
        ? attempt.time.endedAt
        : attempt.time.startedAt > 0
          ? attempt.time.startedAt
          : null,
    attempt: `${attempt.n}:${attempt.attempt}`,
    input: attempt.input.identity,
    command: digest(attempt.scope.measureDefinition ?? attempt.input.identity ?? 'check'),
    approach: approachOf(attempt),
    outcome: outcome === 'passed' ? 'succeeded' : outcome === 'failed' ? 'failed' : 'unknown',
    errorSignature: outcome === 'failed' ? attempt.verified.failureSignature : null,
    materialChange: changeOf(attempt),
    checkDelta: 'unknown',
    costUsd: attempt.cost.micros === null ? null : attempt.cost.micros / 1_000_000,
    intent: null,
    phase: null
  }
}

/**
 * Loop attempts as matcher events. Diagnosis is investigation and waiting is a wait, neither of
 * which counts as a failed retry; a healthy sample also waits, because the signals start a new
 * problem after one and repeats must not span it. A steer or restore clears earlier runs, like a
 * gap: repeats can't be claimed across a change of course. Digests only; claimed words never
 * leave as text.
 */
export function loopProgressEvents(
  attempts: readonly LoopAttempt[],
  droppedAttempts: number
): ProgressMatchEvent[] {
  const events: ProgressMatchEvent[] = droppedAttempts > 0 ? [gapEvent('dropped')] : []
  for (const attempt of attempts) {
    if (attempt.activity === 'healthy') {
      // A healthy sample starts a new problem, so earlier repeats must not span it.
      events.push({
        ...baseOf(attempt),
        kind: 'wait',
        outcome: 'unknown',
        errorSignature: null,
        costUsd: null,
        approach: null
      })
      continue
    }
    if (attempt.input.steered || attempt.input.restored) {
      events.push(gapEvent(`course-${attempt.n}-${attempt.attempt}`))
    }
    const event = baseOf(attempt)
    if (attempt.activity === 'waiting') {
      events.push({
        ...event,
        kind: 'wait',
        outcome: 'unknown',
        errorSignature: null,
        costUsd: null,
        approach: null
      })
    } else if (attempt.activity === 'diagnosis') {
      events.push({ ...event, kind: 'investigation', checkDelta: 'unknown' })
    } else {
      events.push({
        ...event,
        checkDelta: CHECK_DELTA[attempt.disposition as keyof typeof CHECK_DELTA] ?? 'unknown'
      })
    }
  }
  return events
}

/** Advisory matcher findings over a loop's attempts. Decides nothing; the loop policy still does. */
export function loopProgressFindings(
  attempts: readonly LoopAttempt[],
  droppedAttempts: number
): ProgressMatchResult['findings'] {
  return matchProgressEvents(loopProgressEvents(attempts, droppedAttempts), {
    coverage: 'checks-only',
    ending: 'running'
  }).findings
}

function historyEvent(
  event: AttemptHistoryEvent,
  coverage: AttemptHistory['coverage']
): ProgressMatchEvent {
  if (event.kind === 'gap') {
    return gapEvent(event.id)
  }
  return {
    id: event.id,
    kind: coverage === 'checks-only' ? 'check' : 'command',
    scope: event.scope,
    actor: event.actor,
    at: null,
    attempt: `${event.attempt.n}:${event.attempt.attempt}`,
    input: event.input,
    command: event.command,
    approach: null,
    outcome: event.outcome,
    errorSignature: event.errorSignature,
    materialChange: event.change === 'unknown' ? null : event.change === 'changed',
    checkDelta: event.checkDelta,
    costUsd: null,
    intent: null,
    phase: null
  }
}

/**
 * A portable attempt history as matcher events, so the same sanitized sequence a loop recorded
 * can be replayed without a trajectory database. Approach identity is not in a history, so
 * alternation stays a reported coverage gap there.
 */
export function progressEventsFromAttemptHistory(history: AttemptHistory): ProgressMatchEvent[] {
  return history.events.map((event) => historyEvent(event, history.coverage))
}
