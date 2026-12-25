import { z } from 'zod'
import {
  compareMeasurements,
  type ComparisonCandidate
} from '@quirky/plugin-sdk/objective-comparison'
import { canonicalDigest } from './canonical-digest'
import {
  actorSchema,
  comparisonBasis,
  decisionReasonSchema,
  epochMsSchema,
  evidenceBasisSchema,
  measurementSchema,
  sha256Schema,
  tokenSchema,
  toSdkMetric,
  type EvaluationMetric,
  type Measurement
} from './evidence-records'
import { toMeasurement, type MeanInterval } from './mean-interval'

const count = z.number().int().nonnegative()

export const armResultSchema = z.strictObject({
  configurationDigest: sha256Schema,
  constraints: z.array(
    z.strictObject({
      id: tokenSchema,
      status: z.enum(['passed', 'failed', 'unknown']),
      reason: tokenSchema.nullable()
    })
  ),
  measurements: z.record(tokenSchema, measurementSchema)
})

/** Candidate minus baseline, in the metric's own unit. */
export const measuredEffectSchema = z.strictObject({
  delta: measurementSchema,
  relation: z.enum(['better', 'worse', 'equal', 'uncertain', 'unknown']),
  /** The whole interval stays within the metric's tolerance or beats the baseline. */
  noWorse: z.boolean()
})

/**
 * `launched` trials ran under Quirky's control. For `recorded` ones it only ran the checks: a person
 * says what they cost and whether each had a new session, so they can't put a change into live use.
 */
export const trialOriginSchema = z.enum(['launched', 'recorded'])

/** One candidate against one baseline. It says what was measured and approves nothing. */
export const evaluationVerdictSchema = z.strictObject({
  version: z.literal(1),
  id: tokenSchema,
  experimentId: tokenSchema,
  planDigest: sha256Schema,
  /** Set when the plan was made for a frozen shortlist. */
  shortlistDigest: sha256Schema.nullable(),
  basis: evidenceBasisSchema,
  nature: z.enum(['measured', 'simulated']),
  origin: trialOriginSchema,
  outcome: z.enum(['eligible', 'rejected', 'inconclusive']),
  candidate: armResultSchema,
  baseline: armResultSchema,
  effects: z.record(tokenSchema, measuredEffectSchema),
  coverage: z.strictObject({
    /** Independent issue families, which is what the uncertainty is based on. */
    units: count,
    plannedPairs: count,
    completePairs: count,
    omittedPairs: count
  }),
  reasons: z.array(decisionReasonSchema),
  evidenceIds: z.array(tokenSchema),
  evaluator: actorSchema,
  startedAt: epochMsSchema,
  decidedAt: epochMsSchema
})

export type ArmResult = z.infer<typeof armResultSchema>
export type MeasuredEffect = z.infer<typeof measuredEffectSchema>
export type EvaluationVerdict = z.infer<typeof evaluationVerdictSchema>

export function evaluationVerdictDigest(verdict: EvaluationVerdict): string {
  return canonicalDigest('evaluation-verdict', verdict)
}

/** The SDK judges the difference against zero, so ties and limits mean the same everywhere. */
export function toMeasuredEffect(
  metric: EvaluationMetric,
  interval: MeanInterval,
  evidence: Measurement['evidence']
): MeasuredEffect {
  const delta = toMeasurement(interval, metric.unit, evidence)
  const none = { ...delta, value: 0, uncertainty: null, reason: null }
  return { delta, ...compareMeasurements(toSdkMetric(metric), delta, none) }
}

/** `arm` is the candidate or the baseline. The ID is the configuration digest. */
export function toComparisonCandidate(
  verdict: EvaluationVerdict,
  arm: 'candidate' | 'baseline',
  withdrawn: string | null
): ComparisonCandidate {
  const { configurationDigest, constraints, measurements } = verdict[arm]
  return {
    version: 1,
    id: configurationDigest,
    parentId: arm === 'candidate' ? verdict.baseline.configurationDigest : null,
    withdrawn,
    basis: comparisonBasis(verdict.basis),
    constraints: [...constraints],
    metrics: { ...measurements }
  }
}
