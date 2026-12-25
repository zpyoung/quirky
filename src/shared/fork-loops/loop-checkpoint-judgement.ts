import { compareReadings } from './adaptive-assessment'
import type { AdaptiveLoopConfig, ImproveObjective } from './adaptive-objective'
import { DEFAULT_CONFIRM_READINGS } from './adaptive-objective'
import type { ObjectiveExplanation, ProgressVerdict } from './adaptive-observation'
import type { CheckpointMetrics, CheckpointStanding, LoopAttempt } from './loop-checkpoint'
import type { LoopCheckpointPolicy } from './loop-checkpoint-policy'

export type CheckpointJudgement = {
  metrics: CheckpointMetrics | null
  standing: CheckpointStanding
  eligible: boolean
  ineligibleReason: string | null
  /** Whether this result replaces the best verified one. */
  leads: boolean
}

type JudgedState = {
  iteration: LoopAttempt | null
  input: string | null
  protectedPathHits: readonly string[]
  /** The last attempt never finished, so what it touched was not checked. */
  uncheckedAttempt: boolean
}

const STANDING_OF: Record<ProgressVerdict, CheckpointStanding> = {
  progress: 'better',
  'no-material-change': 'same',
  regression: 'worse',
  unknown: 'unknown'
}

const readingsNeeded = ({
  confirmReadings = DEFAULT_CONFIRM_READINGS
}: ImproveObjective['metric']) => confirmReadings

function metricsOf(
  { objective }: AdaptiveLoopConfig,
  explanation: ObjectiveExplanation
): CheckpointMetrics | null {
  if (objective.kind !== 'complete') {
    const { current } = explanation
    return (
      current && {
        kind: 'reading',
        value: current.value,
        unit: current.unit,
        readings: current.readings
      }
    )
  }
  const required = objective.signals.filter((signal) => signal.required).length
  const missing = explanation.unmet.filter((item) => item.kind === 'signal').length
  return explanation.evidence.length === 0
    ? null
    : { kind: 'signals', passing: required - missing, required }
}

function ineligibility(
  adaptive: AdaptiveLoopConfig,
  explanation: ObjectiveExplanation,
  metrics: CheckpointMetrics | null,
  state: JudgedState
): string | null {
  if (state.input === null) {
    return 'the workspace state could not be identified'
  }
  if (state.protectedPathHits.length > 0) {
    return `protected paths were touched: ${state.protectedPathHits.join(', ')}`
  }
  if (state.uncheckedAttempt) {
    return 'the last attempt did not finish, so protected paths were not checked'
  }
  const constraints = explanation.unmet.filter((item) => item.kind === 'constraint')
  if (constraints.length > 0) {
    return `constraints not met: ${constraints.map(({ id, status }) => `${id} ${status}`).join(', ')}`
  }
  if (metrics === null) {
    return 'nothing was measured'
  }
  if (adaptive.objective.kind === 'complete' || metrics.kind !== 'reading') {
    return null
  }
  if (adaptive.objective.kind === 'maintain') {
    return explanation.unmet.length > 0 ? 'the last sample was not healthy' : null
  }
  const needed = readingsNeeded(adaptive.objective.metric)
  return metrics.readings < needed ? `${metrics.readings} of ${needed} readings taken` : null
}

/**
 * Judges a workspace state from what the host measured about it. Thresholds and repeat readings are
 * the objective's own: for a metric this only recognises the result the objective already ranks best.
 */
export function judgeCheckpoint(
  adaptive: AdaptiveLoopConfig,
  explanation: ObjectiveExplanation,
  incumbent: CheckpointMetrics | null,
  state: JudgedState
): CheckpointJudgement {
  const metrics = metricsOf(adaptive, explanation)
  const reason = ineligibility(adaptive, explanation, metrics, state)
  const eligible = reason === null
  const broken = explanation.unmet.some(
    (item) => item.kind === 'constraint' && item.status === 'failed'
  )
  const judged = ((): { standing: CheckpointStanding; leads: boolean } => {
    switch (adaptive.objective.kind) {
      case 'improve': {
        const { objective } = adaptive
        const { best, progress } = explanation
        // a comparison can prefer a version whose metric only ties, and `best` ranks the metric alone
        const preferred = objective.comparison !== undefined && progress === 'progress'
        const leads =
          eligible &&
          (preferred ||
            (best !== null &&
              best.iteration === (state.iteration?.n ?? null) &&
              best.input === state.input))
        const ranksAnother = (reference: number): boolean =>
          best !== null &&
          (objective.comparison
            ? compareReadings(objective, [best.value], reference) !== 'no-material-change'
            : best.value !== reference)
        // the objective may still rank first a result that was withdrawn, or never qualified here
        if (
          !leads &&
          metrics?.kind === 'reading' &&
          incumbent?.kind === 'reading' &&
          ranksAnother(incumbent.value)
        ) {
          const readings =
            metrics.readings < readingsNeeded(objective.metric) ? [] : [metrics.value]
          const verdict = compareReadings(objective, readings, incumbent.value)
          const gains = eligible && verdict === 'progress'
          return {
            standing: verdict === 'progress' && !gains ? 'unknown' : STANDING_OF[verdict],
            leads: gains
          }
        }
        const standing: CheckpointStanding = leads
          ? 'better'
          : progress === 'regression'
            ? 'worse'
            : progress === 'no-material-change'
              ? 'same'
              : 'unknown'
        return { standing, leads }
      }
      case 'complete': {
        const before = incumbent?.kind === 'signals' ? incumbent.passing : 0
        const passing = metrics?.kind === 'signals' ? metrics.passing : null
        const unread = explanation.unmet.some(({ status }) => status === 'unavailable')
        if (passing === null || (passing <= before && unread)) {
          return { standing: 'unknown', leads: false }
        }
        return {
          standing: passing > before ? 'better' : passing < before ? 'worse' : 'same',
          leads: eligible && passing > before
        }
      }
      case 'maintain':
        // drift can come from outside the files, so it never counts against them
        return { standing: eligible ? 'same' : 'unknown', leads: eligible }
    }
  })()
  return {
    metrics,
    eligible,
    ineligibleReason: reason,
    leads: judged.leads,
    standing: broken && adaptive.objective.kind !== 'maintain' ? 'worse' : judged.standing
  }
}

export type RankedCheckpoint = {
  seq: number
  iteration: LoopAttempt | null
  standing: CheckpointStanding
  eligible: boolean
  leads: boolean
  withdrawnReason: string | null
  restoredFrom: number | null
}

export type CheckpointRoles<T> = { baseline: T | null; best: T | null; latest: T | null }

/** The three references of one objective revision and scope, from its checkpoints oldest first. */
export function checkpointRoles<T extends RankedCheckpoint>(
  checkpoints: readonly T[]
): CheckpointRoles<T> {
  return {
    baseline: checkpoints[0] ?? null,
    best:
      checkpoints.findLast(
        ({ leads, eligible, withdrawnReason }) => leads && eligible && withdrawnReason === null
      ) ?? null,
    latest: checkpoints.at(-1) ?? null
  }
}

export type RecoveryVerdict =
  | { kind: 'recover'; to: number; worseIterations: number }
  /** The best result was restored and measured worse than it was recorded to be. */
  | { kind: 'not-reproduced'; checkpoint: number }

/**
 * Whether the exploration allowance is spent. Iterations up to `exploredThrough` were accepted or
 * already recovered from; one that could not be measured neither uses the allowance nor renews it.
 */
export function recoveryVerdict(
  policy: Pick<LoopCheckpointPolicy, 'explorationIterations'>,
  checkpoints: readonly RankedCheckpoint[],
  exploredThrough: number
): RecoveryVerdict | null {
  const { best, latest } = checkpointRoles(checkpoints)
  if (!best || !latest || latest.seq === best.seq || latest.standing !== 'worse') {
    return null
  }
  if (latest.restoredFrom === best.seq) {
    return { kind: 'not-reproduced', checkpoint: best.seq }
  }
  const worse = new Set<number>()
  for (let index = checkpoints.length - 1; index >= 0; index -= 1) {
    const checkpoint = checkpoints[index]
    if (!checkpoint || checkpoint.standing === 'better' || checkpoint.standing === 'same') {
      break
    }
    if (checkpoint.standing === 'worse' && (checkpoint.iteration?.n ?? 0) > exploredThrough) {
      worse.add(checkpoint.iteration?.n ?? 0)
    }
  }
  return worse.size > policy.explorationIterations
    ? { kind: 'recover', to: best.seq, worseIterations: worse.size }
    : null
}
