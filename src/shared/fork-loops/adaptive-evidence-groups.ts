import type {
  AdaptiveLoopConfig,
  HardConstraint,
  MetricBounds,
  TradeoffMetric
} from './adaptive-objective'
import { DEFAULT_CONFIRM_READINGS, OBJECTIVE_METRIC_ID } from './adaptive-objective'
import type { LoopObservation, ObjectiveReading } from './adaptive-observation'
import type { AdaptiveDecisionContext, LoopQueueItemView } from './loop-decision-rules'
import type { IterationRecord } from './loop-types'

export const LOOP_EVIDENCE_SCOPE = 'loop'
/** An item-scoped queue with no item in flight, so nothing taken for an item counts. */
export const BETWEEN_ITEMS_SCOPE = 'item:none'
/** Failed tries per signal and workspace state before its reading counts as unavailable. */
export const MEASUREMENT_ATTEMPTS = 2

export type EvidenceStatus = 'passed' | 'failed' | 'unavailable' | 'unobserved'

/** Everything observed about one workspace state after one iteration (null before the first). */
export type EvidenceGroup = {
  iteration: LoopObservation['iteration']
  input: string | null
  observations: LoopObservation[]
}

export type ScopeEvidence = {
  /** Oldest first; `current` is always last. */
  groups: EvidenceGroup[]
  current: EvidenceGroup
  /** Settled iterations that worked on this scope, oldest first. */
  settled: IterationRecord[]
  attemptsSince: number
}

/** Names one taking of a queue item, so a repeated queue cannot reuse an earlier pass's evidence. */
export function queueClaimKey(item: Pick<LoopQueueItemView, 'id' | 'claim'>): string {
  return `item:${item.id}#${item.claim ?? 0}`
}

export function isQueueItemScoped(config: {
  adaptive?: AdaptiveLoopConfig
  promptSource: { kind: 'repeat' | 'queue' }
}): boolean {
  return config.adaptive?.evidenceScope === 'queue-item' && config.promptSource.kind === 'queue'
}

/** What evidence taken now is about: the whole loop, or only the queue item in flight. */
export function evidenceScopeOf(
  config: Parameters<typeof isQueueItemScoped>[0],
  queue: readonly LoopQueueItemView[]
): string {
  if (!isQueueItemScoped(config)) {
    return LOOP_EVIDENCE_SCOPE
  }
  const inFlight = queue.find((item) => item.state === 'in-flight')
  return inFlight ? queueClaimKey(inFlight) : BETWEEN_ITEMS_SCOPE
}

/** The iterations that finished working on `scope`, in the order given. */
export function settledIterationsOf<
  T extends { endReason: IterationRecord['endReason'] | null; queueClaim?: string | null }
>(iterations: readonly T[], scope: string): T[] {
  return iterations.filter(
    ({ endReason, queueClaim }) =>
      endReason === 'settled' && (scope === LOOP_EVIDENCE_SCOPE || queueClaim === scope)
  )
}

function sameIteration(a: LoopObservation['iteration'], b: LoopObservation['iteration']): boolean {
  return a?.n === b?.n && a?.attempt === b?.attempt
}

/**
 * The evidence that may still count for `scope`: observations of the current definition of each
 * signal, grouped by the workspace state they describe. Older revisions and other scopes drop out
 * here, so no rule downstream can reach them.
 */
export function collectScopeEvidence(
  context: Omit<AdaptiveDecisionContext, 'reviewedHitsThrough'>,
  history: readonly IterationRecord[],
  scope: string
): ScopeEvidence {
  const settled = settledIterationsOf(history, scope)
  const last = settled.at(-1)
  const current: EvidenceGroup = {
    iteration: last ? { n: last.n, attempt: last.attempt } : null,
    input: context.currentInput,
    observations: []
  }
  const groups: EvidenceGroup[] = []
  for (const observation of context.observations) {
    const since = context.objective.since[observation.signalId]
    if (
      observation.scope !== scope ||
      since === undefined ||
      observation.objectiveRevision < since
    ) {
      continue
    }
    const matches = (group: EvidenceGroup): boolean =>
      group.input === observation.input && sameIteration(group.iteration, observation.iteration)
    let group = matches(current) ? current : groups.find(matches)
    if (!group) {
      group = { iteration: observation.iteration, input: observation.input, observations: [] }
      groups.push(group)
    }
    group.observations.push(observation)
  }
  return { groups: [...groups, current], current, settled, attemptsSince: context.attemptsSince }
}

/**
 * When a checkpoint's or a race's files took the place of what an iteration left; null while they
 * didn't. What is measured from then on isn't that iteration's result.
 */
export type FilesReplacedAt = (
  iteration: NonNullable<LoopObservation['iteration']>
) => number | null

/**
 * The last evidence of each of the latest `count` settled iterations; null where none was taken.
 * With `replacedAt` it is only about what the iteration itself left.
 */
export function latestIterationGroups(
  evidence: ScopeEvidence,
  count: number,
  replacedAt: FilesReplacedAt = () => null
): (EvidenceGroup | null)[] {
  return evidence.settled.slice(-count).map((record) => {
    const until = replacedAt(record) ?? Infinity
    return (
      evidence.groups.findLast(
        ({ iteration, observations: [first] }) =>
          first !== undefined && first.at <= until && sameIteration(iteration, record)
      ) ?? null
    )
  })
}

/** Observations of `signalId` that mean something; without a known input none of them do. */
function measured(group: EvidenceGroup, signalId: string): LoopObservation[] {
  return group.input === null
    ? []
    : group.observations.filter(
        (observation) => observation.signalId === signalId && observation.value.kind !== 'unknown'
      )
}

/**
 * Whether another try may still get a reading. Failures count per iteration, not per workspace
 * state, so a check that rewrites the workspace each time cannot be retried forever.
 */
export function canRetry(evidence: ScopeEvidence, signalId: string): boolean {
  const failures = evidence.groups
    .filter((group) => sameIteration(group.iteration, evidence.current.iteration))
    .flatMap(({ observations }) => observations)
    .filter(
      (observation) =>
        observation.signalId === signalId &&
        observation.at >= evidence.attemptsSince &&
        (observation.value.kind === 'unknown' || observation.input === null)
    )
  return failures.length < MEASUREMENT_ATTEMPTS
}

/** Whether `signalId` still needs observing on the current workspace state. */
export function needsObservation(evidence: ScopeEvidence, signalId: string): boolean {
  return measured(evidence.current, signalId).length === 0 && canRetry(evidence, signalId)
}

export function withinBounds(value: number, bounds: MetricBounds): boolean {
  return value >= (bounds.min ?? -Infinity) && value <= (bounds.max ?? Infinity)
}

function lastObservation(group: EvidenceGroup, signalId: string): LoopObservation | undefined {
  return (
    measured(group, signalId).at(-1) ??
    group.observations.findLast((observation) => observation.signalId === signalId)
  )
}

export function signalEvidence(
  group: EvidenceGroup,
  signalId: string,
  bounds?: MetricBounds
): { status: EvidenceStatus; detail?: string } {
  const observation = lastObservation(group, signalId)
  if (!observation) {
    return { status: 'unobserved' }
  }
  const { value } = observation
  switch (value.kind) {
    case 'unknown':
      return { status: 'unavailable', detail: value.reason }
    case 'reading':
      return {
        status: group.input === null ? 'unavailable' : readingStatus(value.value, bounds),
        detail: `${value.value} ${value.unit}`
      }
    case 'comparison':
      return { status: 'unavailable', detail: 'a comparison passes nothing' }
    case 'pass':
      return { status: group.input === null ? 'unavailable' : 'passed' }
    case 'fail':
      return value.detail === undefined
        ? { status: 'failed' }
        : { status: 'failed', detail: value.detail }
  }
}

function readingStatus(value: number, bounds: MetricBounds | undefined): EvidenceStatus {
  return bounds && withinBounds(value, bounds) ? 'passed' : 'failed'
}

export function constraintEvidence(
  group: EvidenceGroup,
  constraint: HardConstraint
): { status: EvidenceStatus; detail?: string } {
  return signalEvidence(
    group,
    constraint.id,
    constraint.probe.kind === 'metric' ? constraint.probe.bounds : undefined
  )
}

export function constraintsHold(
  group: EvidenceGroup,
  constraints: readonly HardConstraint[]
): boolean {
  return constraints.every(
    (constraint) => constraintEvidence(group, constraint).status === 'passed'
  )
}

/** The readings a trade-off's limit allows; undefined when it has none. */
export function limitBounds({
  direction,
  limit
}: Pick<TradeoffMetric, 'direction' | 'limit'>): MetricBounds | undefined {
  return limit === undefined
    ? undefined
    : direction === 'increase'
      ? { min: limit }
      : { max: limit }
}

/** A trade-off's limit counts every reading, so one lucky sample can't pass it. */
export function limitEvidence(
  group: EvidenceGroup,
  metric: TradeoffMetric
): { status: EvidenceStatus; detail?: string } {
  const bounds = limitBounds(metric)
  const readings = metricReadings(group, metric.id)
  const needed = metric.confirmReadings ?? DEFAULT_CONFIRM_READINGS
  if (!bounds) {
    return { status: 'passed' }
  }
  if (readings.length === 0) {
    return signalEvidence(group, metric.id, bounds)
  }
  const missed = readings.find((reading) => !withinBounds(reading, bounds))
  if (missed !== undefined) {
    return { status: 'failed', detail: `${missed} ${metric.unit}` }
  }
  return readings.length < needed
    ? { status: 'unavailable', detail: `${readings.length} of ${needed} readings` }
    : { status: 'passed' }
}

export function metricReadings(group: EvidenceGroup, signalId = OBJECTIVE_METRIC_ID): number[] {
  return measured(group, signalId).flatMap(({ value }) =>
    value.kind === 'reading' ? [value.value] : []
  )
}

export function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  const upper = sorted[middle] ?? Number.NaN
  return sorted.length % 2 === 1 ? upper : ((sorted[middle - 1] ?? Number.NaN) + upper) / 2
}

export function objectiveReading(
  group: EvidenceGroup | null,
  unit: string
): ObjectiveReading | null {
  const values = group ? metricReadings(group) : []
  if (!group || values.length === 0) {
    return null
  }
  return {
    value: median(values),
    unit,
    readings: values.length,
    iteration: group.iteration?.n ?? null,
    input: group.input,
    observations: measured(group, OBJECTIVE_METRIC_ID).map(({ seq }) => seq)
  }
}
