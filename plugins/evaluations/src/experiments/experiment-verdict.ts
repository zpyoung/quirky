import {
  compareCandidates,
  type ComparisonReasonCode
} from '@quirky/plugin-sdk/objective-comparison'
import { canonicalDigest } from '../evidence/canonical-digest'
import {
  toComparisonCandidate,
  type ArmResult,
  type EvaluationVerdict
} from '../evidence/evaluation-verdict'
import {
  configurationDigest,
  decisionReason,
  isSameActor,
  type Actor,
  type DecisionReason
} from '../evidence/evidence-records'
import { toMeasurement } from '../evidence/mean-interval'
import {
  planComparison,
  type ExperimentArm,
  type ExperimentPlan,
  type FrozenPlan,
  type PlannedMetric
} from './experiment-plan'
import { pairedEffects, type PairedReport } from './paired-effects'
import { runtimeDrift } from './runtime-drift'
import { trialEvidence, type TrialLedger } from './trial-ledger'
import type { TrialEvidence, TrialResult } from './trial-result'
import type { PlannedTrial } from './trial-schedule'

type ConstraintFinding = { row: ArmResult['constraints'][number]; evidenceIds: string[] }

const idsOf = (results: readonly TrialResult[]): string[] => [
  ...new Set(results.flatMap(({ evidence }) => evidence.map(({ id }) => id)))
]

/**
 * One usable failure settles a constraint. It passes only when every trial that was sent has a
 * usable result saying so, because a trial nobody assessed may hide a violation.
 */
function assessConstraints(
  { constraints }: ExperimentPlan,
  { trials }: TrialLedger,
  evidence: readonly TrialEvidence[]
): ConstraintFinding[] {
  const statusOf = (result: TrialResult, id: string) => {
    const statuses = result.constraints.filter((row) => row.id === id).map(({ status }) => status)
    return statuses.includes('failed')
      ? 'failed'
      : statuses.length > 0 && statuses.every((status) => status === 'passed')
        ? 'passed'
        : 'unknown'
  }
  // a cancelled trial was never sent, so it can't have broken anything
  const sent = evidence.filter(({ trial }) => trials[trial.operationId].state !== 'cancelled')
  const isUsable = ({ reasons }: TrialEvidence): boolean => reasons.length === 0
  const resultsOf = (entries: readonly TrialEvidence[]): TrialResult[] =>
    entries.flatMap(({ result }) => result ?? [])
  const usable = resultsOf(sent.filter(isUsable))
  const unusable = resultsOf(sent.filter((entry) => !isUsable(entry)))
  const extra = usable.flatMap((result) =>
    result.constraints.flatMap(({ id, status }) =>
      status === 'failed' && !constraints.includes(id) ? [id] : []
    )
  )
  return [...constraints, ...new Set(extra)].map((id) => {
    const failing = usable.filter((result) => statusOf(result, id) === 'failed')
    if (failing.length > 0) {
      const reason = failing[0].constraints.find(
        (row) => row.id === id && row.status === 'failed'
      )?.reason
      return {
        row: { id, status: 'failed' as const, reason: reason ?? null },
        evidenceIds: idsOf(failing)
      }
    }
    const passing = usable.filter((result) => statusOf(result, id) === 'passed')
    if (passing.length > 0 && passing.length === sent.length) {
      return { row: { id, status: 'passed' as const, reason: null }, evidenceIds: [] }
    }
    const unconfirmed = unusable.filter((result) => statusOf(result, id) === 'failed')
    const open = usable.filter((result) => statusOf(result, id) !== 'passed')
    return {
      row: {
        id,
        status: 'unknown' as const,
        reason: unconfirmed.length > 0 ? 'failure_unconfirmed' : 'not_confirmed_everywhere'
      },
      evidenceIds: idsOf([...unconfirmed, ...open])
    }
  })
}

function armResult(
  { metrics }: ExperimentPlan,
  { candidate }: ExperimentArm,
  report: PairedReport,
  side: 'baseline' | 'candidate',
  constraints: readonly ConstraintFinding[]
): ArmResult {
  return {
    configurationDigest: configurationDigest(candidate.configuration),
    constraints: constraints.map(({ row }) => row),
    measurements: Object.fromEntries(
      metrics.map(({ definition: { id, unit } }, index) => [
        id,
        toMeasurement(report.metrics[index][side], unit, [report.source])
      ])
    )
  }
}

/** Any other code leaves the result open. */
const FAILURES: ReadonlySet<string> = new Set<ComparisonReasonCode>([
  'constraint_failed',
  'limit_failed'
])

type SdkFindings = { failed: DecisionReason[]; unknown: DecisionReason[] }

/** Mandatory constraints and limits are judged by the shared comparison, before any effect. */
function comparisonFindings(
  frozen: FrozenPlan,
  verdict: EvaluationVerdict,
  constraints: readonly ConstraintFinding[],
  sourceId: string
): SdkFindings {
  const report = compareCandidates(planComparison(frozen.plan, frozen.digest), [
    toComparisonCandidate(verdict, 'candidate', null)
  ])
  const found =
    report.status === 'compared' ? report.rows[0].reasons : [{ code: report.reason, subject: null }]
  const evidenceOf = new Map(constraints.map(({ row, evidenceIds }) => [row.id, evidenceIds]))
  const reasons = found.map(({ code, subject }) => {
    const isConstraint = code === 'constraint_failed' || code === 'constraint_unknown'
    const linked = isConstraint ? evidenceOf.get(subject ?? '') : undefined
    return decisionReason(code, subject, linked ?? [sourceId])
  })
  const isFailure = ({ code }: DecisionReason): boolean => FAILURES.has(code)
  return {
    failed: reasons.filter(isFailure),
    unknown: reasons.filter((reason) => !isFailure(reason))
  }
}

/** What keeps the result open whatever the numbers say. */
function openQuestions(
  frozen: FrozenPlan,
  ledger: TrialLedger,
  evidence: readonly TrialEvidence[],
  evaluator: Actor
): DecisionReason[] {
  const { plan } = frozen
  const pending = evidence.filter(
    ({ trial }) =>
      !['recorded', 'omitted', 'cancelled'].includes(ledger.trials[trial.operationId].state)
  )
  const drift = runtimeDrift(frozen, evidence)
  const mixed = evidence.flatMap(({ reasons }) =>
    reasons
      .filter(({ code }) => code === 'evidence_nature_mismatch')
      .flatMap(({ evidenceIds }) => evidenceIds)
  )
  return [
    ...(pending.length > 0 ? [decisionReason('trials_pending', String(pending.length))] : []),
    ...(ledger.phase === 'cancelled'
      ? [decisionReason('experiment_cancelled', plan.experimentId)]
      : []),
    ...(isSameActor(evaluator, plan.author)
      ? [decisionReason('evaluator_is_author', evaluator.id)]
      : []),
    ...(drift.isMaterial
      ? [
          decisionReason('runtime_drift', String(drift.trials.length), [
            ...new Set(drift.reasons.flatMap(({ evidenceIds }) => evidenceIds))
          ])
        ]
      : []),
    ...(mixed.length > 0
      ? [decisionReason('simulated_and_measured_mixed', plan.nature, [...new Set(mixed)])]
      : [])
  ]
}

function missingEvidence({ minimumEvidence }: ExperimentPlan, report: PairedReport) {
  const { units, unitsByKind, maximumOmittedShare } = minimumEvidence
  const isTooPatchy = report.omitted.length > report.plannedPairs * maximumOmittedShare
  const kinds = Object.entries(unitsByKind).filter(
    ([kind, needed]) =>
      (Object.hasOwn(report.unitsByKind, kind) ? report.unitsByKind[kind] : 0) < needed
  )
  return [
    ...(report.units < units ? [decisionReason('too_few_units', `${report.units}/${units}`)] : []),
    ...kinds.map(([kind]) => decisionReason('too_few_units_of_kind', kind)),
    ...(isTooPatchy ? [decisionReason('too_many_omitted_pairs')] : [])
  ]
}

const EVIDENCE_GAPS = new Set(['too_few_units', 'too_few_units_of_kind', 'too_many_omitted_pairs'])

/** Also true of a rejection that a few cases were enough for. */
export const lacksEvidence = ({ reasons }: Pick<EvaluationVerdict, 'reasons'>): boolean =>
  reasons.some(({ code }) => EVIDENCE_GAPS.has(code))

/** A broken cap says nothing about how far the next trial could go, so the amount stays open. */
function capNotes({ metrics }: ExperimentPlan, report: PairedReport): DecisionReason[] {
  return metrics.flatMap(({ definition, role }, index) =>
    role !== 'observed' && report.metrics[index].overCap.length > 0
      ? [decisionReason('amount_over_cap', definition.id, [report.source.id])]
      : []
  )
}

function costNotes({ metrics }: ExperimentPlan, report: PairedReport): DecisionReason[] {
  const isCostMetricOpen = metrics.some(
    ({ definition }, index) =>
      definition.category === 'cost' &&
      report.metrics[index].delta.exactUnits < report.metrics[index].delta.units
  )
  const { baseline, candidate } = report.totals
  return isCostMetricOpen || baseline.costMicros === null || candidate.costMicros === null
    ? [decisionReason('cost_unknown')]
    : []
}

/**
 * Where one trial attempt's evidence came from, when the lane that ran it can prove it for that
 * exact attempt and its receipt. A historical seal for the same operation never proves a later
 * attempt, and a frozen plan's origin never substitutes for this proof on the measured path.
 */
export type TrialOriginOf = (trial: PlannedTrial, attempt: number) => 'launched' | 'recorded'

function decideArm(
  frozen: FrozenPlan,
  ledger: TrialLedger,
  all: readonly TrialEvidence[],
  arm: ExperimentArm,
  evaluator: Actor,
  decidedAt: number,
  origin: EvaluationVerdict['origin']
): EvaluationVerdict {
  const { plan, digest } = frozen
  const ofArm = (armId: string): TrialEvidence[] => all.filter(({ trial }) => trial.armId === armId)
  const own = ofArm(arm.armId)
  const evidence = [...ofArm(plan.baseline.armId), ...own]
  const report = pairedEffects(frozen, ledger, all, arm.armId)
  const { source } = report
  const constraints = assessConstraints(plan, ledger, own)
  const baselineConstraints = assessConstraints(plan, ledger, ofArm(plan.baseline.armId))
  const draft: EvaluationVerdict = {
    version: 1,
    id: `verdict_${canonicalDigest('verdict', [source.digest, evaluator]).slice(0, 40)}`,
    experimentId: plan.experimentId,
    planDigest: digest,
    shortlistDigest: plan.shortlistDigest,
    basis: plan.basis,
    nature: plan.nature,
    origin,
    outcome: 'inconclusive',
    candidate: armResult(plan, arm, report, 'candidate', constraints),
    baseline: armResult(plan, plan.baseline, report, 'baseline', baselineConstraints),
    effects: Object.fromEntries(report.metrics.map(({ metricId, effect }) => [metricId, effect])),
    coverage: {
      units: report.units,
      plannedPairs: report.plannedPairs,
      completePairs: report.plannedPairs - report.omitted.length,
      omittedPairs: report.omitted.length
    },
    reasons: [],
    evidenceIds: idsOf(evidence.flatMap(({ result }) => result ?? [])),
    evaluator,
    startedAt: ledger.startedAt ?? decidedAt,
    decidedAt
  }
  const compared = comparisonFindings(frozen, draft, constraints, source.id)
  const isConstraint = ({ code }: DecisionReason): boolean => code === 'constraint_failed'
  const about = (code: string, metric: PlannedMetric): DecisionReason =>
    decisionReason(code, metric.definition.id, [source.id])
  const effectOf = ({ definition }: PlannedMetric) => draft.effects[definition.id]
  const deciding = plan.metrics.filter(({ role }) => role !== 'observed')
  const guardrails = plan.metrics.filter(({ role }) => role === 'guardrail')

  const violations = compared.failed.filter(isConstraint)
  const open = openQuestions(frozen, ledger, evidence, evaluator)
  const losses = [
    ...compared.failed.filter((reason) => !isConstraint(reason)),
    ...deciding
      .filter((metric) => effectOf(metric).relation === 'worse')
      .map((metric) => about('metric_worse', metric))
  ]
  const gaps = [
    ...missingEvidence(plan, report),
    ...compared.unknown,
    ...guardrails
      .filter((metric) => !effectOf(metric).noWorse && effectOf(metric).relation !== 'worse')
      .map((metric) => about('guardrail_unproven', metric))
  ]
  const primary = plan.metrics.filter(({ role }) => role === 'primary')
  const isImproved = primary.every((metric) => effectOf(metric).relation === 'better')
  const isUnchanged = primary.every((metric) => effectOf(metric).relation === 'equal')
  const outcome =
    violations.length > 0
      ? 'rejected'
      : open.length > 0
        ? 'inconclusive'
        : losses.length > 0
          ? 'rejected'
          : gaps.length > 0
            ? 'inconclusive'
            : isImproved
              ? 'eligible'
              : isUnchanged
                ? 'rejected'
                : 'inconclusive'
  return {
    ...draft,
    outcome,
    reasons: [
      ...violations,
      ...open,
      ...losses,
      ...gaps,
      ...primary.flatMap((metric) => {
        const { relation } = effectOf(metric)
        return relation === 'better'
          ? [about('primary_better', metric)]
          : relation === 'equal'
            ? [about('no_improvement', metric)]
            : relation === 'worse'
              ? []
              : [about('primary_unproven', metric)]
      }),
      ...(report.omitted.length > 0
        ? [decisionReason('pairs_omitted', String(report.omitted.length))]
        : []),
      ...costNotes(plan, report),
      ...capNotes(plan, report),
      ...(plan.nature === 'simulated' ? [decisionReason('simulated_evidence')] : []),
      ...frozen.advisories
    ]
  }
}

/**
 * One verdict per candidate. It approves nothing and changes no selection. The frozen plan keeps
 * its historical origin; a verdict reads `launched` only when a measured lane proves every
 * counted trial launched under its binding, so recorded or manual evidence never relabels.
 */
export function decideExperiment({
  frozen,
  ledger,
  evaluator,
  decidedAt,
  trialOrigin
}: {
  frozen: FrozenPlan
  ledger: TrialLedger
  evaluator: Actor
  decidedAt: number
  trialOrigin?: TrialOriginOf
}): EvaluationVerdict[] {
  if (ledger.planDigest !== frozen.digest) {
    throw new Error('experiment_ledger_belongs_to_another_plan')
  }
  const evidence = trialEvidence(frozen, ledger)
  const counted = evidence.filter(({ result }) => result !== null)
  const isProvenLaunched =
    frozen.plan.nature === 'measured' &&
    trialOrigin !== undefined &&
    counted.length > 0 &&
    counted.every(
      ({ trial }) => trialOrigin(trial, ledger.trials[trial.operationId].attempt) === 'launched'
    )
  // On the measured path, absent or contradictory proof reads recorded, whatever the frozen
  // plan says. Only lanes with no proof mechanism at all (scripted/simulated) keep plan origin,
  // and those can never qualify a deployment, which also requires measured nature.
  const origin: EvaluationVerdict['origin'] = isProvenLaunched
    ? 'launched'
    : trialOrigin === undefined && frozen.plan.nature !== 'measured'
      ? frozen.plan.origin
      : 'recorded'
  return frozen.plan.candidates.map((arm) =>
    decideArm(frozen, ledger, evidence, arm, evaluator, decidedAt, origin)
  )
}
