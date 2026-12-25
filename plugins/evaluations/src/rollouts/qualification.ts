import { compareCandidates, compareMeasurements } from '@quirky/plugin-sdk/objective-comparison'
import { z } from 'zod'
import {
  evaluationVerdictSchema,
  toComparisonCandidate,
  type EvaluationVerdict
} from '../evidence/evaluation-verdict'
import {
  actorSchema,
  cohortKey,
  comparisonBasis,
  configurationDigest,
  decisionReason,
  epochMsSchema,
  isSameActor,
  sha256Schema,
  tokenSchema,
  toSdkMetric,
  type DecisionReason
} from '../evidence/evidence-records'
import {
  isShortlisted,
  shortlistFreezeDigest,
  shortlistFreezeSchema,
  type ShortlistFreeze
} from '../evidence/search-objective'
import type { Deployment } from './deployment-record'

/** Kept per dataset revision. A rejected result is a use too. */
export const holdoutUseSchema = z.strictObject({
  datasetDigest: sha256Schema,
  candidateDigest: sha256Schema,
  verdictId: tokenSchema,
  at: epochMsSchema,
  /** Anyone outside the evaluation who saw cases, labels or results. */
  exposedTo: z.array(actorSchema)
})

/** Null means the record couldn't be read, which never qualifies. */
export const qualificationEvidenceSchema = z.strictObject({
  verdict: evaluationVerdictSchema.nullable(),
  shortlist: shortlistFreezeSchema.nullable(),
  holdoutUses: z.array(holdoutUseSchema).nullable(),
  withdrawnDatasets: z.array(sha256Schema).nullable()
})

type HoldoutUse = z.infer<typeof holdoutUseSchema>
export type QualificationEvidence = z.infer<typeof qualificationEvidenceSchema>

type Report = (isProblem: boolean, code: string, subject?: string | null) => void

function checkMeasurements(
  { metrics, constraints }: Deployment,
  verdict: EvaluationVerdict,
  report: Report
): DecisionReason[] {
  for (const metric of metrics.filter(({ category }) => category === 'quality')) {
    const { id } = metric
    const effect = Object.hasOwn(verdict.effects, id) ? verdict.effects[id] : undefined
    // the experiment may have allowed a larger loss than this deployment does
    const isShown =
      effect?.noWorse &&
      effect.delta.uncertainty !== null &&
      compareMeasurements(toSdkMetric(metric), effect.delta, {
        ...effect.delta,
        value: 0,
        uncertainty: null
      }).noWorse
    report(!isShown, 'quality_not_shown', id)
  }
  const basis = Object.entries(comparisonBasis(verdict.basis))
  const comparison = compareCandidates(
    {
      version: 1,
      id: verdict.id,
      revision: '1',
      basis: Object.fromEntries(
        basis.flatMap(([key, value]) => (value === null ? [] : [[key, value]]))
      ),
      constraints: [...constraints],
      metrics: metrics.map(toSdkMetric),
      uncertainty: 'supported-only'
    },
    [toComparisonCandidate(verdict, 'candidate', null)]
  )
  if (comparison.status === 'unreadable') {
    return [decisionReason(comparison.reason, verdict.id, [verdict.id])]
  }
  return comparison.rows.flatMap(({ selectable, reasons }) =>
    selectable
      ? []
      : reasons
          .filter((reason) => reason.code !== 'metric_unknown')
          .map(({ code, subject }) => decisionReason(code, subject, [verdict.id]))
  )
}

function checkShortlist(
  deployment: Deployment,
  verdict: EvaluationVerdict,
  shortlist: ShortlistFreeze | null,
  report: Report
): void {
  report(verdict.basis.partition !== 'holdout', 'holdout_required', verdict.basis.partition)
  if (shortlist === null) {
    report(true, 'shortlist_missing')
    return
  }
  const digest = configurationDigest(deployment.candidate.configuration)
  report(verdict.shortlistDigest !== shortlistFreezeDigest(shortlist), 'shortlist_mismatch')
  report(!isShortlisted(shortlist, digest), 'candidate_not_shortlisted', digest)
  report(cohortKey(shortlist.cohort) !== cohortKey(deployment.cohort), 'shortlist_other_cohort')
  report(shortlist.frozenAt >= verdict.startedAt, 'shortlist_frozen_late', shortlist.id)
}

/** Untouched means no other verdict used this dataset revision, whoever asked for it. */
function checkHoldout(
  verdict: EvaluationVerdict,
  uses: readonly HoldoutUse[] | null,
  report: Report
): void {
  const dataset = verdict.basis.dataset
  if (uses === null || dataset === null) {
    report(true, 'holdout_history_unknown')
    return
  }
  const ofDataset = uses.filter(({ datasetDigest }) => datasetDigest === dataset.digest)
  const isOwn = (use: HoldoutUse): boolean =>
    use.verdictId === verdict.id && use.candidateDigest === verdict.candidate.configurationDigest
  report(!ofDataset.some(isOwn), 'holdout_use_unrecorded', dataset.id)
  for (const use of ofDataset) {
    report(!isOwn(use), 'holdout_reused', use.verdictId)
    report(use.exposedTo.length > 0, 'holdout_exposed', use.verdictId)
  }
}

/** Search and validation scores alone authorize nothing. An empty list does. */
export function qualificationProblems({
  deployment,
  verdict,
  shortlist,
  holdoutUses,
  withdrawnDatasets,
  now
}: QualificationEvidence & { deployment: Deployment; now: number }): DecisionReason[] {
  if (verdict === null) {
    return [decisionReason('verdict_missing')]
  }
  const problems: DecisionReason[] = []
  const report: Report = (isProblem, code, subject = null) => {
    if (isProblem) {
      problems.push(decisionReason(code, subject, [verdict.id]))
    }
  }
  const { basis, candidate, baseline, evaluator } = verdict
  report(verdict.outcome !== 'eligible', `verdict_${verdict.outcome}`)
  report(verdict.nature !== 'measured', 'evidence_simulated')
  report(verdict.decidedAt > now || verdict.startedAt > verdict.decidedAt, 'verdict_time_invalid')
  report(
    candidate.configurationDigest !== configurationDigest(deployment.candidate.configuration),
    'candidate_changed',
    candidate.configurationDigest
  )
  report(
    baseline.configurationDigest !== deployment.parent.digest,
    'verdict_other_parent',
    baseline.configurationDigest
  )
  report(
    cohortKey(basis.cohort) === null || cohortKey(basis.cohort) !== cohortKey(deployment.cohort),
    'verdict_other_cohort'
  )
  report(basis.scoring.digest !== deployment.scoring.digest, 'scoring_changed', basis.scoring.id)
  report(
    basis.partition === 'development' || basis.partition === 'live',
    'partition_not_independent',
    basis.partition
  )
  report(basis.providers !== deployment.stopRules.providers, 'provider_drift', basis.providers)
  report(withdrawnDatasets === null, 'dataset_status_unknown')
  report(
    basis.dataset !== null && (withdrawnDatasets ?? []).includes(basis.dataset.digest),
    'dataset_withdrawn',
    basis.dataset?.id
  )
  report(
    deployment.authors.some((author) => isSameActor(author, evaluator)),
    'evaluator_is_author',
    evaluator.id
  )
  problems.push(...checkMeasurements(deployment, verdict, report))
  // a searched candidate can't skip the holdout by calling itself direct
  const isSearched =
    deployment.origin === 'search' || verdict.shortlistDigest !== null || shortlist !== null
  if (isSearched) {
    checkShortlist(deployment, verdict, shortlist, report)
  }
  if (isSearched || basis.partition === 'holdout') {
    checkHoldout(verdict, holdoutUses, report)
  }
  return problems
}
