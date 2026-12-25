import { z } from 'zod'
import { comparisonBasisKey, type CandidateRow } from '@quirky/plugin-sdk/objective-comparison'
import { canonicalDigest } from '../evidence/canonical-digest'
import {
  armResultSchema,
  evaluationVerdictDigest,
  type EvaluationVerdict
} from '../evidence/evaluation-verdict'
import {
  comparisonBasis,
  epochMsSchema,
  evidenceBasisSchema,
  metricDefinitionSchema,
  sha256Schema,
  tokenSchema,
  type DecisionReason,
  type EvidenceBasis,
  type TaskCohort
} from '../evidence/evidence-records'

const natureSchema = z.enum(['measured', 'simulated'])

/** Fixed before anything is scored, so nobody can choose tolerances to suit a result. */
export const frontierRulesSchema = z.strictObject({
  version: z.literal(1),
  id: tokenSchema,
  basis: evidenceBasisSchema,
  nature: natureSchema,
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
  at: epochMsSchema
})

export type FrontierRules = z.infer<typeof frontierRulesSchema>
export type FrontierEntry = z.infer<typeof frontierEntrySchema>
export type FrontierEvent = z.infer<typeof frontierEventSchema>

export type FrontierRow = Pick<
  CandidateRow,
  'standing' | 'selectable' | 'dominatedBy' | 'tiedWith' | 'uncertainAgainst'
> & {
  configurationDigest: string
  parentDigest: string | null
  isBaseline: boolean
  reasons: DecisionReason[]
  /** Null when nobody measured it. Older results of the same configuration are listed too. */
  evidenceId: string | null
  evidenceDigest: string | null
  olderEvidenceIds: string[]
  decidedAt: number | null
  measurements: FrontierEntry['result']['measurements']
}

export type FrontierRecord = {
  version: 1
  rules: FrontierRules
  rulesDigest: string
  baselineDigest: string
  /** Everything it was built from, so building it again gives the same rows. */
  entries: FrontierEntry[]
  events: FrontierEvent[]
  /** The record this one replaces. That one is kept as it was. */
  previousDigest: string | null
  builtAt: number
  rows: FrontierRow[]
  omittedCandidates: number
  isPartial: boolean
  advisories: DecisionReason[]
}

export type IntendedCandidate = {
  version: 1
  frontierDigest: string
  cohort: TaskCohort
  configurationDigest: string
  selection: string
  evidenceIds: string[]
  frozenAt: number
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
  groups: { basis: EvidenceBasis; nature: FrontierEntry['nature']; entries: FrontierEntry[] }[]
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
      entries: group
    })),
    ungrouped
  }
}

export function basisOf({
  basis,
  nature
}: Pick<FrontierEntry, 'basis' | 'nature'>): Record<string, string | null> {
  return { ...comparisonBasis(basis), nature }
}
