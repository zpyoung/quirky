import { z } from 'zod'
import {
  compareCandidates,
  type ComparisonCandidate,
  type ObjectiveComparison
} from '@quirky/plugin-sdk/objective-comparison'
import { armResultSchema } from '../evidence/evaluation-verdict'
import {
  actorSchema,
  configurationDigest,
  decisionReason,
  epochMsSchema,
  evidenceRefSchema,
  isSameActor,
  sha256Schema,
  tokenSchema,
  toSdkMetric,
  type Actor,
  type DecisionReason,
  type EvaluationMetric,
  type Measurement
} from '../evidence/evidence-records'
import type { SearchObjective } from '../evidence/search-objective'

const MINIMUM_UNITS = 'search:minimum-units'

export const BASELINE_ATTEMPT_ID = 'baseline'

export const developmentScoreSchema = z.strictObject({
  version: z.literal(1),
  attemptId: tokenSchema,
  candidateDigest: sha256Schema,
  baselineDigest: sha256Schema,
  scoringDigest: sha256Schema,
  developmentDigest: sha256Schema,
  environment: sha256Schema,
  evaluator: actorSchema,
  nature: z.enum(['measured', 'simulated']),
  result: armResultSchema,
  evidence: z.array(evidenceRefSchema).min(1),
  evaluatedAt: epochMsSchema
})

export type DevelopmentScore = z.infer<typeof developmentScoreSchema>

export function searchTarget(objective: SearchObjective): EvaluationMetric {
  const target = objective.metrics.find(({ id }) => id === objective.targetMetricId)
  if (!target) {
    throw new Error('search_target_metric_unknown')
  }
  return target
}

export function searchComparison(objective: SearchObjective): ObjectiveComparison {
  return {
    version: 1,
    id: objective.id,
    revision: String(objective.revision),
    basis: {
      development: objective.developmentDigest,
      scoring: objective.scoring.digest,
      environment: objective.environment
    },
    constraints: [...new Set([...objective.constraints, MINIMUM_UNITS])],
    metrics: objective.metrics.map(toSdkMetric),
    uncertainty: 'supported-only'
  }
}

function hasMinimumUnits(objective: SearchObjective, score: DevelopmentScore): boolean {
  const { measurements } = score.result
  return objective.metrics
    .filter(
      ({ id, category, limit }) =>
        category === 'quality' || limit !== null || id === objective.targetMetricId
    )
    .every(
      ({ id }) =>
        Object.hasOwn(measurements, id) && (measurements[id].samples ?? 0) >= objective.minimumUnits
    )
}

/** The SDK takes a value without a recorded spread as exact. Here it supports nothing. */
export function withUnknownSpread(
  measurements: Readonly<Record<string, Measurement>>
): Record<string, Measurement> {
  return Object.fromEntries(
    Object.entries(measurements).map(([id, measurement]) => [
      id,
      measurement.value !== null && measurement.uncertainty === null
        ? { ...measurement, uncertainty: { low: null, high: null } }
        : measurement
    ])
  )
}

/** The ID is the configuration digest. */
export function toSearchCandidate(
  objective: SearchObjective,
  score: DevelopmentScore
): ComparisonCandidate {
  const { constraints, measurements } = score.result
  return {
    version: 1,
    id: score.candidateDigest,
    parentId: score.baselineDigest,
    withdrawn: null,
    basis: {
      development: score.developmentDigest,
      scoring: score.scoringDigest,
      environment: score.environment
    },
    constraints: [
      ...constraints.filter(({ id }) => id !== MINIMUM_UNITS),
      {
        id: MINIMUM_UNITS,
        status: hasMinimumUnits(objective, score) ? 'passed' : 'unknown',
        reason: null
      }
    ],
    metrics: withUnknownSpread(measurements)
  }
}

function measurementProblems(objective: SearchObjective, score: DevelopmentScore) {
  const { measurements } = score.result
  const known = new Set(score.evidence.map(({ id }) => id))
  return objective.metrics.flatMap(({ id, unit, range }) => {
    if (!Object.hasOwn(measurements, id)) {
      return []
    }
    const measurement = measurements[id]
    const ends = [
      measurement.value,
      measurement.uncertainty?.low ?? null,
      measurement.uncertainty?.high ?? null
    ]
    const isOutside =
      range !== null && ends.some((end) => end !== null && (end < range.min || end > range.max))
    return [
      ...(measurement.unit === unit ? [] : [decisionReason('unit_mismatch', id)]),
      ...(isOutside ? [decisionReason('value_out_of_range', id)] : []),
      ...measurement.evidence
        .filter((entry) => !known.has(entry.id))
        .map((entry) => decisionReason('measurement_evidence_unlisted', id, [entry.id]))
    ]
  })
}

/** Why a score can't count. `workers` are all of the search's workers: none may judge a candidate. */
export function scoreProblems(
  objective: SearchObjective,
  attempt: { attemptId: string; candidateDigest: string; workers: readonly Actor[] },
  score: DevelopmentScore
): DecisionReason[] {
  const problems: DecisionReason[] = []
  const report = (isProblem: boolean, code: string, subject: string | null = null): void => {
    if (isProblem) {
      problems.push(decisionReason(code, subject))
    }
  }
  report(score.attemptId !== attempt.attemptId, 'attempt_mismatch', score.attemptId)
  report(
    score.candidateDigest !== attempt.candidateDigest ||
      score.result.configurationDigest !== attempt.candidateDigest,
    'candidate_mismatch',
    score.candidateDigest
  )
  report(
    score.baselineDigest !== configurationDigest(objective.baseline.configuration),
    'baseline_mismatch',
    score.baselineDigest
  )
  report(score.scoringDigest !== objective.scoring.digest, 'scoring_mismatch', score.scoringDigest)
  report(
    score.developmentDigest !== objective.developmentDigest,
    'development_cases_mismatch',
    score.developmentDigest
  )
  report(score.environment !== objective.environment, 'environment_mismatch', score.environment)
  report(
    attempt.workers.some((worker) => isSameActor(worker, score.evaluator)),
    'evaluator_is_worker',
    score.evaluator.id
  )
  report(
    isSameActor(objective.author, score.evaluator),
    'evaluator_is_proposer',
    score.evaluator.id
  )
  for (const entry of score.evidence) {
    const reject = (isProblem: boolean, code: string): void => {
      if (isProblem) {
        problems.push(decisionReason(code, entry.origin, [entry.id]))
      }
    }
    reject(entry.origin !== 'independent', 'evidence_not_independent')
    reject(entry.partition !== 'development', 'evidence_not_development')
    reject(entry.nature !== score.nature, 'evidence_nature_mismatch')
    reject(entry.quality === 'partial' || entry.quality === 'unavailable', 'evidence_incomplete')
  }
  problems.push(...measurementProblems(objective, score))
  const compared = compareCandidates(searchComparison(objective), [
    toSearchCandidate(objective, score)
  ])
  report(
    compared.status === 'unreadable' || compared.rows[0].standing === 'unreadable',
    'score_unreadable'
  )
  return problems
}
