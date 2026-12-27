// Scoped attempt summaries: the shared derivation every history question reads (FAB-71).

import {
  isTrajectoryUnknown,
  projectTrajectory,
  type Known,
  type TrajectoryAttempt as GraphAttempt,
  type TrajectoryEvent,
  type TrajectoryOutcome
} from '../packages/plugin-sdk/trajectory'
import {
  TRAJECTORY_HISTORY_LIMITS,
  type TrajectoryAttemptRef,
  type TrajectoryAttemptSummary,
  type TrajectoryHistoryCoverage,
  type TrajectoryHistoryScope,
  type TrajectoryHistoryStep,
  type TrajectorySpendGroup,
  type TrajectoryUnavailableReason
} from './trajectory-history-contract'

/** Stable identity of one attempt inside its scope, for opaque references between calls. */
export function refKey(ref: TrajectoryAttemptRef): string {
  return JSON.stringify([ref.project, ref.host, ref.run, ref.attempt])
}

/** A name a producer gave in public, or an explicit unknown. Fingerprints compare, never display. */
export function publicName(value: Known<string>): Known<string> {
  if (isTrajectoryUnknown(value)) {
    return value
  }
  return value.startsWith('fp:') ? { unknown: 'not_public' } : value
}

export function keyText(key: Known<string>): string {
  return isTrajectoryUnknown(key) ? 'unknown' : key
}

function orderOf(event: TrajectoryEvent): readonly [number, string, string] {
  const sequence = event.source.sequence
  return [
    typeof sequence === 'number' ? sequence : Number.MAX_SAFE_INTEGER,
    isTrajectoryUnknown(event.observedAt) ? '' : event.observedAt,
    event.id
  ] as const
}

function compareOrder(
  left: readonly [number, string, string],
  right: readonly [number, string, string]
): number {
  if (left[0] !== right[0]) {
    return left[0] - right[0]
  }
  if (left[1] !== right[1]) {
    return left[1].localeCompare(right[1])
  }
  return left[2].localeCompare(right[2])
}

function knownNullableString(value: TrajectoryEvent['snapshot']): Known<string | null> {
  if (isTrajectoryUnknown(value)) {
    return { unknown: value.unknown }
  }
  return value === null ? null : (value.digest ?? value.id)
}

function agreedString(values: readonly Known<string>[]): Known<string> {
  const known = [...new Set(values.filter((value) => !isTrajectoryUnknown(value)))].sort()
  if (known.length === 1) {
    return known[0] ?? { unknown: 'not_reported' }
  }
  if (known.length > 1) {
    return { unknown: 'conflicting_values' }
  }
  const unknowns = [
    ...new Set(values.filter(isTrajectoryUnknown).map((value) => value.unknown))
  ].sort()
  return { unknown: unknowns[0] ?? 'not_reported' }
}

function agreedNullable(values: readonly Known<string | null>[]): Known<string | null> {
  const known = values.filter((value) => !isTrajectoryUnknown(value))
  if (known.length === 0) {
    return agreedString([])
  }
  const first = known[0]
  return known.every((value) => value === first)
    ? (first ?? null)
    : { unknown: 'conflicting_values' }
}

/** Spend of one attempt: each billed usage node once, replays excluded, currencies never added. */
function spendOfAttempt(
  attempt: GraphAttempt,
  eventsById: ReadonlyMap<string, TrajectoryEvent>
): TrajectorySpendGroup[] {
  const groups = new Map<string, { micros: bigint; requests: number }>()
  for (const node of attempt.nodes) {
    if (node.type !== 'usage' || node.charge !== 'new') {
      continue
    }
    for (const id of node.events) {
      const event = eventsById.get(id)
      if (!event || event.type !== 'usage' || isTrajectoryUnknown(event.cost)) {
        continue
      }
      const key = JSON.stringify([event.cost.currency, event.cost.quality])
      const held = groups.get(key) ?? { micros: 0n, requests: 0 }
      held.micros += BigInt(/^\d+$/.test(event.cost.micros) ? event.cost.micros : '0')
      held.requests += 1
      groups.set(key, held)
    }
  }
  return [...groups.entries()]
    .map(([key, held]) => {
      // SAFETY: key was produced by JSON.stringify of currency and quality in this module
      const [currency, quality] = JSON.parse(key) as [string, string]
      return { currency, quality, micros: held.micros.toString(), requests: held.requests }
    })
    .sort(
      (left, right) =>
        left.currency.localeCompare(right.currency) || left.quality.localeCompare(right.quality)
    )
}

function stepName(type: string, events: readonly TrajectoryEvent[]): Known<string> {
  if (type === 'tool') {
    for (const event of events) {
      if (event.type === 'tool') {
        return publicName(event.name)
      }
    }
    return { unknown: 'not_reported' }
  }
  if (type === 'check') {
    for (const event of events) {
      if (event.type === 'check') {
        return publicName(event.check)
      }
    }
    return { unknown: 'not_reported' }
  }
  return { unknown: 'not_named' }
}

function stepKey(type: string, name: Known<string>): string {
  if (type === 'tool' || type === 'check') {
    return `${type}:${keyText(name)}`
  }
  return type
}

/** Steps in delivery order within the attempt, enriched from the events behind each graph node. */
function stepsOf(
  attempt: GraphAttempt,
  eventsById: ReadonlyMap<string, TrajectoryEvent>
): TrajectoryHistoryStep[] {
  const ranked = attempt.nodes.flatMap((node) => {
    const held = node.events.flatMap((id) => {
      const event = eventsById.get(id)
      return event ? [event] : []
    })
    if (held.length === 0) {
      return []
    }
    const rank = held.map(orderOf).sort(compareOrder)[0]
    return rank ? [{ node, held, rank }] : []
  })
  ranked.sort((left, right) => compareOrder(left.rank, right.rank))
  return ranked.map(({ node, held }) => {
    const name = stepName(node.type, held)
    const snapshotEvent = held[0]
    return {
      key: stepKey(node.type, name),
      nodeId: node.id,
      type: node.type,
      name,
      outcome: node.outcome,
      events: [...node.events].sort(),
      snapshot: snapshotEvent
        ? knownNullableString(snapshotEvent.snapshot)
        : { unknown: 'not_reported' }
    }
  })
}

/**
 * The attempt's ending. Turn-based harnesses (journal capture, Pi host settlement) settle
 * turns and never attempts, so the graph's attempt outcome stays missing there; the last
 * turn settlement in delivery order is that attempt's ending. No settlement of either
 * kind means no ending is known, and nothing is invented.
 */
function attemptOutcome(
  attempt: GraphAttempt,
  steps: readonly TrajectoryHistoryStep[]
): Known<TrajectoryOutcome> {
  if (!isTrajectoryUnknown(attempt.outcome)) {
    return attempt.outcome
  }
  for (let index = steps.length - 1; index >= 0; index -= 1) {
    const step = steps[index]
    if (step.type === 'settlement' && step.outcome !== null && !isTrajectoryUnknown(step.outcome)) {
      return step.outcome
    }
  }
  return attempt.outcome
}

function summarizeAttempt(
  attempt: GraphAttempt,
  eventsById: ReadonlyMap<string, TrajectoryEvent>
): TrajectoryAttemptSummary {
  const held = attempt.nodes.flatMap((node) =>
    node.events.flatMap((id) => {
      const event = eventsById.get(id)
      return event ? [event] : []
    })
  )
  const allSteps = stepsOf(attempt, eventsById)
  const cap = TRAJECTORY_HISTORY_LIMITS.maxStepsPerAttempt
  const times = held.map((event) => event.observedAt)
  const knownTimes = times.filter((value) => !isTrajectoryUnknown(value)).sort()
  return {
    ref: {
      project: attempt.project,
      host: attempt.host,
      run: attempt.run,
      attempt: attempt.attempt
    },
    sessions: [...attempt.sessions].sort(),
    origin: attempt.origin,
    outcome: attemptOutcome(attempt, allSteps),
    steps: allSteps.slice(0, cap),
    stepsTotal: allSteps.length,
    stepsTruncated: allSteps.length > cap,
    gaps: attempt.gaps,
    startedAt: knownTimes[0] ?? { unknown: 'not_reported' },
    endedAt: knownTimes.at(-1) ?? { unknown: 'not_reported' },
    spend: spendOfAttempt(attempt, eventsById),
    objectiveRevision: agreedNullable(held.map((event) => event.scope.objectiveRevision)),
    branch: agreedNullable(held.map((event) => event.scope.branch))
  }
}

export type ScopedAttempts = {
  summaries: TrajectoryAttemptSummary[]
  eventsById: Map<string, TrajectoryEvent>
  scopedEvents: TrajectoryEvent[]
  coverage: TrajectoryHistoryCoverage
}

/** Every attempt of the scope, in one deterministic order, whatever the delivery order was. */
export function scopedAttemptSummaries(
  events: readonly TrajectoryEvent[],
  scope: TrajectoryHistoryScope
): ScopedAttempts {
  const scopedEvents = events.filter(
    (event) => event.scope.project === scope.project && event.scope.host === scope.host
  )
  const eventsById = new Map(scopedEvents.map((event) => [event.id, event]))
  const graph = projectTrajectory(scopedEvents)
  const summaries = graph.attempts
    .map((attempt) => summarizeAttempt(attempt, eventsById))
    .sort(compareSummaries)
  const gaps = [
    ...new Set(summaries.flatMap((summary) => summary.gaps.map((gap) => gap.reason)))
  ].sort()
  return {
    summaries,
    eventsById,
    scopedEvents,
    coverage: {
      eventsScanned: scopedEvents.length,
      attemptsScanned: summaries.length,
      gaps,
      truncated:
        scopedEvents.length >= TRAJECTORY_HISTORY_LIMITS.maxEventsScanned ||
        summaries.some((summary) => summary.stepsTruncated)
    }
  }
}

function compareSummaries(left: TrajectoryAttemptSummary, right: TrajectoryAttemptSummary): number {
  const leftAt = isTrajectoryUnknown(left.startedAt) ? '' : left.startedAt
  const rightAt = isTrajectoryUnknown(right.startedAt) ? '' : right.startedAt
  return (
    leftAt.localeCompare(rightAt) ||
    left.ref.run.localeCompare(right.ref.run) ||
    left.ref.attempt.localeCompare(right.ref.attempt)
  )
}

/** The shared work cap and cancellation check every history operation starts with. */
export function trajectoryGate(
  events: readonly TrajectoryEvent[],
  signal?: AbortSignal
): { reason: TrajectoryUnavailableReason; detail: string } | null {
  if (signal?.aborted) {
    return { reason: 'cancelled', detail: 'The caller cancelled this query.' }
  }
  if (events.length > TRAJECTORY_HISTORY_LIMITS.maxEventsScanned) {
    return {
      reason: 'too_large',
      detail: `This scope holds more than ${TRAJECTORY_HISTORY_LIMITS.maxEventsScanned} events.`
    }
  }
  return null
}

export function trajectoryUnavailable(
  reason: TrajectoryUnavailableReason,
  detail: string
): { status: 'unavailable'; reason: TrajectoryUnavailableReason; detail: string } {
  return { status: 'unavailable', reason, detail }
}
