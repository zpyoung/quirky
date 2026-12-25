import type { SearchObjective } from '../evidence/search-objective'
import type { Measurement } from '../evidence/evidence-records'
import { configurationDigest, type EvaluationMetric } from '../evidence/evidence-records'
import { toMeasurement } from '../evidence/mean-interval'
import { metricMeanInterval } from '../evidence/metric-interval'
import { exactRange, familyUnits, UNKNOWN_RANGE, type UnitRange } from '../evidence/unit-range'
import type { AttemptRecording } from '../experiments/attempt-recording'
import { HIDDEN_TESTS } from '../experiments/hidden-test-scorer'
import { conditionStatus, statedCondition, type RecordedCase } from '../experiments/recorded-plan'
import { brokenTrialLimit } from '../experiments/trial-result'
import type { SearchFile } from './search-file'
import type { DevelopmentScore } from './search-score'

/** One attempt with what a person said and what the hidden tests found. Null is unknown. */
export type JudgedAttempt = {
  about: RecordedCase
  recording: AttemptRecording | null
  tests: { outcome: 'passed' | 'failed' | 'unavailable'; failedChecks: readonly string[] } | null
}

type Judge = (attempt: JudgedAttempt) => UnitRange
const rangeOf = (value: number | null | undefined): UnitRange =>
  value == null ? UNKNOWN_RANGE : exactRange(value)

function judges(file: SearchFile): Record<string, { of: Judge; bounds: { min: 0; max: number } }> {
  const { attemptCostMicros } = file.limits
  const { trialTimeoutMs } = file
  const attemptLimits = {
    trialTimeoutMs,
    limits: { perTrial: { costMicros: attemptCostMicros } }
  }
  return {
    'hidden-tests-passed': {
      of: ({ recording, tests }) => {
        const costMicros = recording?.spend?.micros ?? null
        const elapsedMs = recording?.durationMs ?? null
        const brokenLimit = brokenTrialLimit(attemptLimits, { costMicros, elapsedMs })
        if (recording?.ended === 'timed-out' || brokenLimit !== null) {
          return exactRange(0)
        }
        // One without a cost or time may have run out as well.
        const isKnown =
          tests && tests.outcome !== 'unavailable' && costMicros !== null && elapsedMs !== null
        return isKnown ? exactRange(tests.outcome === 'passed' ? 1 : 0) : UNKNOWN_RANGE
      },
      bounds: { min: 0, max: 1 }
    },
    // An attempt over a limit has already failed, so it counts as one that stopped there.
    cost: {
      of: ({ recording }) =>
        rangeOf(recording?.spend && Math.min(recording.spend.micros, attemptCostMicros)),
      bounds: { min: 0, max: attemptCostMicros }
    },
    time: {
      of: ({ recording }) =>
        rangeOf(
          recording?.durationMs == null ? null : Math.min(recording.durationMs, trialTimeoutMs)
        ),
      bounds: { min: 0, max: trialTimeoutMs }
    }
  }
}

/** Nothing about an attempt counts when it ran under other conditions, or nobody knows which. */
function ranAsAgreed({ environment, providers }: SearchFile, { recording }: JudgedAttempt) {
  const isSame = (kind: 'environment' | 'providers', agreed: string): boolean => {
    const stated = recording?.[kind] ?? null
    return stated !== null && statedCondition(kind, stated) === statedCondition(kind, agreed)
  }
  return (
    recording?.isNewSession === true &&
    isSame('environment', environment) &&
    isSame('providers', providers)
  )
}

function measure(
  file: SearchFile,
  metric: EvaluationMetric,
  attempts: readonly JudgedAttempt[],
  evidence: Measurement['evidence']
): Measurement {
  const { of, bounds } = judges(file)[metric.id]
  const units = familyUnits(
    attempts.map((attempt) => ({
      familyId: attempt.about.family,
      range: ranAsAgreed(file, attempt) ? of(attempt) : UNKNOWN_RANGE
    }))
  )
  const interval = metricMeanInterval(metric, units, (1 - file.confidence) / 2, bounds)
  return { ...toMeasurement(interval, metric.unit, evidence), samples: interval.exactUnits }
}

function constraintStatus(
  file: SearchFile,
  constraint: string,
  attempts: readonly JudgedAttempt[]
): 'passed' | 'failed' | 'unknown' {
  const statuses = attempts.map((attempt) =>
    attempt.tests && attempt.tests.outcome !== 'unavailable' && ranAsAgreed(file, attempt)
      ? conditionStatus(constraint, attempt.about, attempt.tests.failedChecks)
      : 'unknown'
  )
  return statuses.includes('failed')
    ? 'failed'
    : statuses.length === 0 || statuses.includes('unknown')
      ? 'unknown'
      : 'passed'
}

/** What Quirky's own hidden tests say about one candidate on the development cases. */
export function developmentScore(
  file: SearchFile,
  objective: SearchObjective,
  about: { attemptId: string; candidateDigest: string; evidenceId: string; at: number },
  attempts: readonly JudgedAttempt[]
): DevelopmentScore {
  const { attemptId, candidateDigest, evidenceId, at } = about
  const evidence = [{ id: evidenceId, digest: null }]
  return {
    version: 1,
    attemptId,
    candidateDigest,
    baselineDigest: configurationDigest(objective.baseline.configuration),
    scoringDigest: objective.scoring.digest,
    developmentDigest: objective.developmentDigest,
    environment: objective.environment,
    evaluator: HIDDEN_TESTS,
    nature: 'measured',
    result: {
      configurationDigest: candidateDigest,
      constraints: objective.constraints.map((id) => ({
        id,
        status: constraintStatus(file, id, attempts),
        reason: null
      })),
      measurements: Object.fromEntries(
        objective.metrics.map((metric) => [metric.id, measure(file, metric, attempts, evidence)])
      )
    },
    evidence: [
      {
        ...evidence[0],
        quality: 'reported',
        partition: 'development',
        nature: 'measured',
        origin: 'independent',
        observedAt: at
      }
    ],
    evaluatedAt: at
  }
}
