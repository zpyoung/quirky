import { z } from 'zod'
import { comparisonBasisKey } from '@quirky/plugin-sdk/objective-comparison'
import { canonicalDigest } from '../evidence/canonical-digest'
import {
  armResultSchema,
  evaluationVerdictDigest,
  trialOriginSchema,
  type EvaluationVerdict
} from '../evidence/evaluation-verdict'
import {
  actorSchema,
  comparisonBasis,
  decisionReasonSchema,
  epochMsSchema,
  evidenceBasisSchema,
  metricDefinitionSchema,
  sha256Schema,
  taskCohortSchema,
  tokenSchema
} from '../evidence/evidence-records'

const natureSchema = z.enum(['measured', 'simulated'])

/** Fixed before anything is scored, so nobody can choose tolerances to suit a result. */
export const frontierRulesSchema = z.strictObject({
  version: z.literal(1),
  id: tokenSchema,
  basis: evidenceBasisSchema,
  nature: natureSchema,
  origin: trialOriginSchema,
  metrics: z.array(metricDefinitionSchema).min(1).max(16),
  constraints: z.array(tokenSchema).min(1).max(32),
  /** Independent units that every quality or limited metric needs. */
  minimumUnits: z.number().int().positive(),
  uncertainty: z.literal('supported-only'),
  fixedAt: epochMsSchema
})

export const frontierEntrySchema = z.strictObject({
  evidenceId: tokenSchema,
  evidenceDigest: sha256Schema,
  basis: evidenceBasisSchema,
  nature: natureSchema,
  origin: trialOriginSchema,
  /** What the evaluation concluded. Only an `eligible` one ranks. */
  outcome: z.enum(['eligible', 'rejected', 'inconclusive']),
  startedAt: epochMsSchema,
  decidedAt: epochMsSchema,
  result: armResultSchema,
  parentDigest: sha256Schema.nullable(),
  withdrawn: tokenSchema.nullable()
})

export const frontierEventSchema = z.strictObject({
  kind: z.enum(['provider-drift', 'dataset-withdrawn', 'candidate-withdrawn']),
  /** Digest of the providers, dataset or configuration whose results no longer count. */
  subject: sha256Schema,
  at: epochMsSchema,
  /** Who withdrew it and why. Absent when Quirky did it, because a case was erased. */
  by: actorSchema.optional(),
  note: z.string().min(1).max(2000).optional()
})

export type FrontierRules = z.infer<typeof frontierRulesSchema>
export type FrontierEntry = z.infer<typeof frontierEntrySchema>
export type FrontierEvent = z.infer<typeof frontierEventSchema>

const frontierRowSchema = z.strictObject({
  configurationDigest: sha256Schema,
  parentDigest: sha256Schema.nullable(),
  isBaseline: z.boolean(),
  standing: z.enum([
    'frontier',
    'dominated',
    'infeasible',
    'inconclusive',
    'not-comparable',
    'withdrawn',
    'unreadable'
  ]),
  selectable: z.boolean(),
  reasons: z.array(decisionReasonSchema),
  dominatedBy: z.array(z.strictObject({ id: sha256Schema, better: z.array(tokenSchema) })),
  tiedWith: z.array(sha256Schema),
  uncertainAgainst: z.array(sha256Schema),
  /** Null when nobody measured it. Older results of the same configuration are listed too. */
  evidenceId: tokenSchema.nullable(),
  evidenceDigest: sha256Schema.nullable(),
  olderEvidenceIds: z.array(tokenSchema),
  decidedAt: epochMsSchema.nullable(),
  measurements: armResultSchema.shape.measurements
})

export const frontierRecordSchema = z.strictObject({
  version: z.literal(1),
  rules: frontierRulesSchema,
  rulesDigest: sha256Schema,
  baselineDigest: sha256Schema,
  /** Everything it was built from, so building it again gives the same rows. */
  entries: z.array(frontierEntrySchema),
  events: z.array(frontierEventSchema),
  /** The record this one replaces. That one is kept as it was. */
  previousDigest: sha256Schema.nullable(),
  builtAt: epochMsSchema,
  rows: z.array(frontierRowSchema),
  omittedCandidates: z.number().int().nonnegative(),
  isPartial: z.boolean(),
  advisories: z.array(decisionReasonSchema)
})

export const intendedCandidateSchema = z.strictObject({
  version: z.literal(1),
  frontierDigest: sha256Schema,
  cohort: taskCohortSchema,
  /** With `recorded` results it can't go on to live use. */
  origin: trialOriginSchema,
  configurationDigest: sha256Schema,
  selection: tokenSchema,
  evidenceIds: z.array(tokenSchema),
  namedBy: actorSchema,
  frozenAt: epochMsSchema
})

/** Every result is stored once, however many records it is part of. */
export const storedFrontierSchema = frontierRecordSchema.extend({ entries: z.array(sha256Schema) })

export type FrontierRow = z.infer<typeof frontierRowSchema>
export type FrontierRecord = z.infer<typeof frontierRecordSchema>
export type IntendedCandidate = z.infer<typeof intendedCandidateSchema>

export function frontierRulesDigest(rules: FrontierRules): string {
  return canonicalDigest('frontier-rules', rules)
}

/**
 * The same for equal rules, whenever they were fixed and whatever the dataset is called. Otherwise a
 * repeated experiment would get a comparison of its own, without the results it contradicts.
 */
export function frontierRulesKey(rules: Omit<FrontierRules, 'fixedAt'>): string {
  const { version, id, metrics, constraints, minimumUnits, uncertainty } = rules
  return canonicalDigest('frontier-rules-key', {
    version,
    id,
    basis: basisOf(rules),
    metrics,
    constraints,
    minimumUnits,
    uncertainty
  })
}

export function frontierEntryDigest(entry: FrontierEntry): string {
  return canonicalDigest('frontier-entry', entry)
}

export function intendedCandidateDigest(intended: IntendedCandidate): string {
  return canonicalDigest('intended-candidate', intended)
}

export function frontierDigest(record: FrontierRecord): string {
  return canonicalDigest('cohort-frontier', record)
}

/** Both arms, because the baseline is always shown next to its alternatives. */
export function frontierEntriesFrom(
  verdict: EvaluationVerdict,
  withdrawn: string | null
): FrontierEntry[] {
  const shared = {
    evidenceId: verdict.id,
    evidenceDigest: evaluationVerdictDigest(verdict),
    basis: verdict.basis,
    nature: verdict.nature,
    origin: verdict.origin,
    outcome: verdict.outcome,
    startedAt: verdict.startedAt,
    decidedAt: verdict.decidedAt,
    withdrawn
  }
  return [
    {
      ...shared,
      result: verdict.candidate,
      parentDigest: verdict.baseline.configurationDigest
    },
    {
      ...shared,
      // a rejection is about the candidate alone
      outcome: verdict.outcome === 'inconclusive' ? 'inconclusive' : 'eligible',
      result: verdict.baseline,
      parentDigest: null
    }
  ]
}

/** Results that may share a frontier. Any unrecorded condition leaves a result `ungrouped`. */
export function groupByConditions(entries: readonly FrontierEntry[]): {
  groups: (Pick<FrontierEntry, 'basis' | 'nature' | 'origin'> & { entries: FrontierEntry[] })[]
  ungrouped: FrontierEntry[]
} {
  const groups = new Map<string, FrontierEntry[]>()
  const ungrouped: FrontierEntry[] = []
  for (const entry of entries) {
    const key = comparisonBasisKey(basisOf(entry))
    if (key === null) {
      ungrouped.push(entry)
    } else {
      groups.set(key, [...(groups.get(key) ?? []), entry])
    }
  }
  return {
    groups: [...groups.values()].map((group) => ({
      basis: group[0].basis,
      nature: group[0].nature,
      origin: group[0].origin,
      entries: group
    })),
    ungrouped
  }
}

export function basisOf({
  basis,
  nature,
  origin
}: Pick<FrontierEntry, 'basis' | 'nature' | 'origin'>): Record<string, string | null> {
  return { ...comparisonBasis(basis), nature, origin }
}
