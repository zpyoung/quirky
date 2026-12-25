import { isQueueItemScoped, limitBounds, LOOP_EVIDENCE_SCOPE } from './adaptive-evidence-groups'
import type { AdaptiveIterationDetail } from './adaptive-iteration-detail'
import type { AdaptiveLoopStatus } from './adaptive-loop-status'
import {
  ADAPTIVE_LOOP_VERSION,
  OBJECTIVE_METRIC_ID,
  tradeoffMetrics,
  type AdaptiveLoopConfig,
  type HardConstraint,
  type ImproveObjective,
  type LoopObjective,
  type MetricBounds
} from './adaptive-objective'
import type {
  ObjectiveExplanation,
  ObjectiveReading,
  ProgressVerdict,
  UnmetItem
} from './adaptive-observation'
import { signalName } from './adaptive-signal-name'
import { CRITIC_UNAVAILABLE } from './loop-critic-hold'
import type { SettledLoopDecision } from './loop-owner-decision'
import { isRaceWaiting } from './loop-race'
import type { IterationPhase, IterationSummary, LoopSnapshot, PauseReason } from './loop-types'

/** `unclaimed` waits for the agent to say it is done; `unknown` was never measured. */
export type AdaptiveCheckResult = 'pass' | 'fail' | 'unknown' | 'unclaimed'

export type AdaptiveCheckView = {
  id: string
  label: string
  kind: 'signal' | 'constraint'
  required: boolean
  result: AdaptiveCheckResult
}

export type AdaptiveMeasureView = {
  label: string | null
  unit: string
  direction: ImproveObjective['direction'] | null
  /** Null is a reading nobody has, never zero. */
  baseline: ObjectiveReading | null
  current: ObjectiveReading | null
  best: ObjectiveReading | null
  target: number | null
  healthy: MetricBounds | null
}

export type AdaptiveBestEffort = 'target-not-met' | 'result-unknown' | 'no-target'

export type AdaptiveNextStepCode =
  | 'reconnect-agent'
  | 'answer-decision'
  | 'answer-race'
  | 'applying-decision'
  | 'check-files'
  | 'raise-limit'
  | 'accept-usage'
  | 'answer-agent'
  | 'review-paths'
  | 'fix-agent'
  | 'fix-measurement'
  | 'keep-files'
  | 'choose-result'
  | 'resume'
  | 'measure'
  | 'finish-iteration'
  | 'sample'
  | 'next-iteration'
  | 'none'

export type AdaptiveLoopView = {
  status: AdaptiveLoopStatus
  /** Why `best-effort` is the most that can be said. */
  bestEffort?: AdaptiveBestEffort
  kind: LoopObjective['kind']
  /** The queue item being proven; null when the evidence is about the whole loop. */
  queueItem: string | null
  checks: AdaptiveCheckView[]
  measure: AdaptiveMeasureView | null
  progress: ProgressVerdict | null
  /** False when the last decision was about an earlier goal, or there is none yet. */
  evidenceIsCurrent: boolean
  next: { code: AdaptiveNextStepCode; at?: number }
}

const CAP_REASONS: ReadonlySet<PauseReason> = new Set(['cap-iterations', 'cap-time', 'cap-cost'])
const BEST_EFFORT_REASONS: ReadonlySet<PauseReason> = new Set([
  ...CAP_REASONS,
  'no-progress',
  'queue-exhausted'
])
const BLOCKED_REASONS: ReadonlySet<PauseReason> = new Set([
  'agent-blocked',
  'agent-decide',
  'protected-path',
  'crashed'
])
const CHECKING_PHASES: ReadonlySet<IterationPhase> = new Set(['checking', 'evaluating'])
const WORKING_PHASES: ReadonlySet<IterationPhase> = new Set(['relaunching', 'sending', 'working'])

/** What tells whether a completed loop met its goal. */
export type GoalEvidence = Pick<LoopSnapshot, 'config' | 'objective'> & {
  queue?: readonly Pick<NonNullable<LoopSnapshot['queue']>[number], 'state'>[]
  recentIterations: readonly Pick<IterationSummary, 'endReason' | 'added'>[]
}

function currentExplanation(loop: Pick<LoopSnapshot, 'objective'>): ObjectiveExplanation | null {
  const explanation = loop.objective?.decision?.explanation
  return explanation && explanation.objectiveRevision === loop.objective?.revision
    ? explanation
    : null
}

function isUnmeasured({ status }: UnmetItem): boolean {
  return status === 'unavailable' || status === 'unobserved'
}

/** Whether something the goal needs has no reading; a missing decision counts as one. */
function resultIsUnknown(
  objective: LoopObjective,
  explanation: ObjectiveExplanation | null
): boolean {
  return (
    explanation === null ||
    explanation.unmet.some(isUnmeasured) ||
    // a Complete goal's first result has nothing to compare with, and is still a result
    (objective.kind !== 'complete' &&
      (explanation.progress === 'unknown' || explanation.current === null))
  )
}

/** A folder's changes are never diffed, so its protected paths can't be vouched for. */
function protectedPathsMeasured(loop: GoalEvidence): boolean {
  if ((loop.config.protectedPaths?.length ?? 0) === 0) {
    return true
  }
  const settled = loop.recentIterations.filter(({ endReason }) => endReason === 'settled')
  return settled.length > 0 && settled.every(({ added }) => added !== null)
}

function hasRequiredSignal({ objective }: AdaptiveLoopConfig): boolean {
  switch (objective.kind) {
    case 'complete':
      return objective.signals.some(({ required }) => required)
    case 'improve':
      return objective.target !== undefined
    case 'maintain':
      return false
  }
}

function coversWholeLoop(loop: GoalEvidence, explanation: ObjectiveExplanation): boolean {
  if (!isQueueItemScoped(loop.config)) {
    return explanation.scope === LOOP_EVIDENCE_SCOPE
  }
  const queue = loop.queue ?? []
  return (
    explanation.scope === null && queue.length > 0 && queue.every(({ state }) => state === 'done')
  )
}

/** Whether a loop that completed proved its goal; everything that says so asks here. */
export function isGoalVerified(loop: GoalEvidence, adaptive: AdaptiveLoopConfig): boolean {
  const explanation = currentExplanation(loop)
  return (
    explanation?.outcome === 'succeeded' &&
    explanation.unmet.length === 0 &&
    hasRequiredSignal(adaptive) &&
    coversWholeLoop(loop, explanation) &&
    protectedPathsMeasured(loop)
  )
}

function isInBounds(objective: LoopObjective, explanation: ObjectiveExplanation | null): boolean {
  return (
    objective.kind === 'maintain' &&
    explanation !== null &&
    explanation.current !== null &&
    explanation.unmet.length === 0 &&
    explanation.progress === 'no-material-change'
  )
}

/** What came of the last answered decision, until the loop has gone on past it. */
export function currentDecisionResult(loop: LoopSnapshot): SettledLoopDecision | undefined {
  const last = loop.ownerDecisions?.last
  const isCurrent =
    last !== undefined &&
    // a healthy Maintain loop resumes with samples, and may not start another iteration
    (loop.objective?.decision?.at ?? 0) <= last.at &&
    !loop.recentIterations.some(({ startedAt }) => startedAt > last.at) &&
    (loop.currentIteration?.startedAt ?? 0) <= last.at
  return isCurrent ? last : undefined
}

/** An approved change whose end nobody saw, until the user has resumed past it. */
function hasUnknownChange(loop: LoopSnapshot): boolean {
  return currentDecisionResult(loop)?.state === 'unknown'
}

function statusOf(
  loop: LoopSnapshot,
  adaptive: AdaptiveLoopConfig,
  now: number
): AdaptiveLoopStatus {
  const { objective } = adaptive
  const explanation = currentExplanation(loop)
  if (loop.state === 'stopped') {
    return 'stopped'
  }
  if (loop.state === 'completed') {
    return isGoalVerified(loop, adaptive) ? 'verified' : 'result-unknown'
  }
  if (hasUnknownChange(loop)) {
    return 'result-unknown'
  }
  if (loop.ownerDecisions?.pending) {
    return 'decision'
  }
  if (loop.ownerDecisions?.last?.state === 'approved') {
    return 'working'
  }
  if (loop.state === 'needs-you') {
    return 'blocked'
  }
  if (loop.state === 'paused') {
    const reason = loop.pauseReason
    if (reason && BLOCKED_REASONS.has(reason)) {
      return 'blocked'
    }
    return reason && BEST_EFFORT_REASONS.has(reason) && !isInBounds(objective, explanation)
      ? 'best-effort'
      : 'paused'
  }
  const phase = loop.currentIteration?.phase
  if (phase && CHECKING_PHASES.has(phase)) {
    return 'checking'
  }
  if (phase && WORKING_PHASES.has(phase)) {
    return 'working'
  }
  if (explanation?.outcome === 'observing') {
    return 'checking'
  }
  if (!loop.objective?.decision && loop.iterationsCompleted === 0) {
    return 'waiting'
  }
  if (explanation === null || resultIsUnknown(objective, explanation)) {
    return 'result-unknown'
  }
  if (!isInBounds(objective, explanation)) {
    return 'waiting'
  }
  const dueAt = explanation.nextObservationAt
  return dueAt !== undefined && now <= dueAt ? 'healthy' : 'result-unknown'
}

const SHOWN_GOALS: ReadonlySet<string> = new Set<LoopObjective['kind']>([
  'complete',
  'improve',
  'maintain'
])

/** Snapshots from another host aren't parsed, so a goal written by a newer Quirky can reach here. */
function shownGoal({ config }: Pick<LoopSnapshot, 'config'>): AdaptiveLoopConfig | null {
  const { adaptive } = config
  if (!adaptive) {
    return null
  }
  const version: number = adaptive.version
  return version === ADAPTIVE_LOOP_VERSION && SHOWN_GOALS.has(adaptive.objective.kind)
    ? adaptive
    : null
}

/** An adaptive loop this version can't describe. It must never be shown as a Standard loop. */
export function hasUnknownGoal(loop: Pick<LoopSnapshot, 'config'>): boolean {
  return loop.config.adaptive !== undefined && shownGoal(loop) === null
}

/** What an adaptive loop's goal looks like now; undefined on a Standard loop. */
export function adaptiveLoopStatus(
  loop: LoopSnapshot,
  now: number
): AdaptiveLoopStatus | undefined {
  const adaptive = shownGoal(loop)
  return adaptive ? statusOf(loop, adaptive, now) : undefined
}

function bestEffortOf(
  objective: LoopObjective,
  explanation: ObjectiveExplanation | null
): AdaptiveBestEffort {
  if (resultIsUnknown(objective, explanation)) {
    return 'result-unknown'
  }
  return objective.kind === 'improve' && objective.target === undefined
    ? 'no-target'
    : 'target-not-met'
}

function checksOf(
  { objective, constraints = [] }: AdaptiveLoopConfig,
  explanation: ObjectiveExplanation | null,
  isProven: boolean
): AdaptiveCheckView[] {
  const judged =
    isProven ||
    (explanation !== null &&
      explanation.scope !== null &&
      (objective.kind !== 'maintain' || explanation.current !== null))
  const resultOf = (id: string, required: boolean): AdaptiveCheckResult => {
    const unmet = explanation?.unmet.find(
      (item) => item.id === id && (item.kind === 'signal' || item.kind === 'constraint')
    )
    if (unmet) {
      return unmet.status === 'failed'
        ? 'fail'
        : unmet.status === 'unclaimed'
          ? 'unclaimed'
          : 'unknown'
    }
    // the host reports only what it requires, so silence about an optional check proves nothing
    return judged && required ? 'pass' : 'unknown'
  }
  const signals = objective.kind === 'complete' ? objective.signals : []
  const limits = tradeoffMetrics(objective).flatMap((metric): HardConstraint[] => {
    const bounds = limitBounds(metric)
    return bounds ? [{ ...metric, probe: { ...metric, kind: 'metric', bounds } }] : []
  })
  return [
    ...signals.map<AdaptiveCheckView>((signal) => ({
      id: signal.id,
      label: signalName(signal),
      kind: 'signal',
      required: signal.required,
      result: resultOf(signal.id, signal.required)
    })),
    ...[...constraints, ...limits].map<AdaptiveCheckView>((constraint) => ({
      id: constraint.id,
      label: signalName(constraint),
      kind: 'constraint',
      required: true,
      result: resultOf(constraint.id, true)
    }))
  ]
}

function measureOf(
  objective: LoopObjective,
  explanation: ObjectiveExplanation | null
): AdaptiveMeasureView | null {
  if (objective.kind === 'complete') {
    return null
  }
  return {
    label: objective.metric.label ?? null,
    unit: objective.metric.unit,
    direction: objective.kind === 'improve' ? objective.direction : null,
    baseline: explanation?.baseline ?? null,
    current: explanation?.current ?? null,
    best: explanation?.best ?? null,
    target: objective.kind === 'improve' ? (objective.target ?? null) : null,
    healthy: objective.kind === 'maintain' ? objective.healthy : null
  }
}

function pausedStep({
  pauseReason: reason,
  pauseDetail
}: Pick<LoopSnapshot, 'pauseReason' | 'pauseDetail'>): AdaptiveNextStepCode {
  if (pauseDetail === 'usage-unmeasured') {
    return 'accept-usage'
  }
  // no check is broken, and the detail says where to look
  if (pauseDetail === CRITIC_UNAVAILABLE) {
    return 'resume'
  }
  if (reason && CAP_REASONS.has(reason)) {
    return 'raise-limit'
  }
  switch (reason) {
    case 'agent-blocked':
    case 'agent-decide':
      return 'answer-agent'
    case 'protected-path':
      return 'review-paths'
    case 'crashed':
      return 'fix-agent'
    case 'measurement-unavailable':
      return 'fix-measurement'
    case 'checkpoint-recovery':
      return 'keep-files'
    default:
      return 'resume'
  }
}

function nextStepOf(
  loop: LoopSnapshot,
  explanation: ObjectiveExplanation | null
): AdaptiveLoopView['next'] {
  if (loop.state === 'stopped' || loop.state === 'completed') {
    return { code: loop.resultQuestion?.options ? 'choose-result' : 'none' }
  }
  if (loop.unverifiableSince !== undefined) {
    return { code: 'reconnect-agent' }
  }
  if (hasUnknownChange(loop)) {
    return { code: 'check-files' }
  }
  if (loop.ownerDecisions?.pending) {
    return { code: 'answer-decision' }
  }
  if (loop.ownerDecisions?.last?.state === 'approved') {
    return { code: 'applying-decision' }
  }
  if (loop.state === 'needs-you') {
    return { code: 'answer-agent' }
  }
  if (loop.state === 'paused') {
    // nothing else goes on while a race may still replace the loop's files
    return { code: loop.race && isRaceWaiting(loop.race) ? 'answer-race' : pausedStep(loop) }
  }
  const phase = loop.currentIteration?.phase
  if (phase && WORKING_PHASES.has(phase)) {
    return { code: 'finish-iteration' }
  }
  if ((phase && CHECKING_PHASES.has(phase)) || explanation?.outcome === 'observing') {
    return { code: 'measure' }
  }
  if (explanation?.nextObservationAt !== undefined) {
    return { code: 'sample', at: explanation.nextObservationAt }
  }
  return loop.nextIterationAt === undefined
    ? { code: 'next-iteration' }
    : { code: 'next-iteration', at: loop.nextIterationAt }
}

/**
 * The goal of an adaptive loop as every surface shows it; null on a Standard loop and on one that
 * `hasUnknownGoal`. Anything the host has not measured for the current goal stays unknown here.
 */
export function adaptiveLoopView(loop: LoopSnapshot, now: number): AdaptiveLoopView | null {
  const adaptive = shownGoal(loop)
  if (!adaptive) {
    return null
  }
  const { objective } = adaptive
  const explanation = currentExplanation(loop)
  const status = statusOf(loop, adaptive, now)
  const inFlight = isQueueItemScoped(loop.config)
    ? loop.queue?.find(({ state }) => state === 'in-flight')
    : undefined
  return {
    status,
    ...(status === 'best-effort' ? { bestEffort: bestEffortOf(objective, explanation) } : {}),
    kind: objective.kind,
    queueItem: inFlight?.body ?? null,
    checks: checksOf(adaptive, explanation, status === 'verified'),
    measure: measureOf(objective, explanation),
    progress: explanation?.progress ?? null,
    evidenceIsCurrent: explanation !== null,
    next: nextStepOf(loop, explanation)
  }
}

/** What the host made of a reading; `first` had nothing earlier to compare with. */
export type AdaptiveTrendVerdict = ProgressVerdict | 'first' | 'in-bounds' | 'out-of-bounds'

export type AdaptiveTrendPoint = {
  iteration: { n: number; attempt: number } | null
  at: number
  /** Null when the last try found no reading. */
  value: number | null
  verdict: AdaptiveTrendVerdict
}

export const ADAPTIVE_TREND_LIMIT = 20

/** Taken from the host's decision, so the list can't contradict the result shown beside it. */
function trendVerdict(
  kind: 'improve' | 'maintain',
  { seq, value }: AdaptiveIterationDetail['observations'][number],
  explanation: ObjectiveExplanation | undefined
): AdaptiveTrendVerdict {
  if (value.kind !== 'reading' || !explanation?.evidence.includes(seq)) {
    return 'unknown'
  }
  if (kind === 'improve') {
    return explanation.progress ?? 'first'
  }
  const missed = explanation.unmet.find((item) => item.kind === 'target')
  return missed === undefined
    ? 'in-bounds'
    : missed.status === 'failed'
      ? 'out-of-bounds'
      : 'unknown'
}

/** The metric's last reading after each iteration of the current goal, oldest first. */
export function adaptiveTrend(
  iterations: readonly { n: number; attempt: number; adaptive?: AdaptiveIterationDetail }[],
  kind: 'improve' | 'maintain',
  objectiveRevision: number
): AdaptiveTrendPoint[] {
  return iterations
    .flatMap<AdaptiveTrendPoint>(({ n, attempt, adaptive }) => {
      const last = adaptive?.observations.findLast(
        (observation) =>
          observation.signalId === OBJECTIVE_METRIC_ID &&
          observation.objectiveRevision === objectiveRevision
      )
      return last
        ? [
            {
              iteration: { n, attempt },
              at: last.at,
              value: last.value.kind === 'reading' ? last.value.value : null,
              verdict: trendVerdict(kind, last, adaptive?.decision?.explanation)
            }
          ]
        : []
    })
    .sort((a, b) => a.at - b.at)
    .slice(-ADAPTIVE_TREND_LIMIT)
}

/** A partial or unmeasured cost is a floor, not a total. */
export function costIsPartial(loop: Pick<LoopSnapshot, 'budget'>): boolean {
  const budget = loop.budget
  return (
    budget !== undefined &&
    (budget.costMicros.remainingIsUpperBound ||
      budget.counts.partial > 0 ||
      budget.counts.unavailable > 0 ||
      budget.unmeasured.length > 0)
  )
}
