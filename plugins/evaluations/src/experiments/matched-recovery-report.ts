import { COST_UNIT, type EvaluationMetric } from '../evidence/evidence-records'
import { canonicalDigest } from '../evidence/canonical-digest'
import { evaluationVerdictDigest } from '../evidence/evaluation-verdict'
import {
  freezeExperimentPlan,
  type ExperimentArm,
  type ExperimentPlan,
  type FrozenPlan,
  type PlannedCase,
  type PlannedMetric,
  type RepairStrategy
} from './experiment-plan'
import { decideExperiment } from './experiment-verdict'
import { pairedEffects } from './paired-effects'
import { nextTrials } from './pair-admission'
import { repairStrategyReport, type RepairTrial, type StallLabel } from './repair-report'
import { foldTrialLedger, openTrialLedger, trialEvidence, type TrialLedger } from './trial-ledger'
import { trialLedgerSchema } from './trial-ledger-schema'
import type { TrialResult } from './trial-result'
import { buildTrialSchedule, type PlannedTrial } from './trial-schedule'

/**
 * Seeded, offline, budget-matched recovery comparisons (FAB-80). Every scenario is frozen,
 * run through the real trial ledger and decided by the real verdict path, then reduced to
 * digests, codes, counts and amounts: no case text, prompt, answer or hidden-test material
 * can appear in the report. Nothing here launches a trial, spends money or enables a policy;
 * the scripts below are the whole input, and the same seed always rebuilds the same report.
 */
const REPORT_SEED = 'matched-recovery-seed-1'
const EVALUATOR = { kind: 'plugin', id: 'matched-recovery-fixture' } as const
const revisionOf = (id: string) => ({
  id,
  revision: 1,
  digest: canonicalDigest('matched-recovery-fixture', id)
})

const correctRepair: EvaluationMetric = {
  id: 'verified-correct',
  unit: 'share',
  direction: 'maximize',
  tolerance: 0.05,
  limit: null,
  category: 'quality',
  range: { min: 0, max: 1 }
}
const trialCostMetric: EvaluationMetric = {
  id: 'cost',
  unit: COST_UNIT,
  direction: 'minimize',
  tolerance: 0,
  limit: null,
  category: 'cost',
  range: null
}
const qualityPrimary: PlannedMetric[] = [
  { definition: correctRepair, role: 'primary', caseKinds: null, failureValue: 0 },
  { definition: trialCostMetric, role: 'observed', caseKinds: null, failureValue: null }
]
const savingsPrimary: PlannedMetric[] = [
  { definition: trialCostMetric, role: 'primary', caseKinds: null, failureValue: null },
  { definition: correctRepair, role: 'guardrail', caseKinds: null, failureValue: 0 }
]

function armOf(armId: string): ExperimentArm {
  return {
    armId,
    candidate: {
      id: armId,
      configuration: { definition: revisionOf(`definition-${armId}`), contextPolicy: null },
      parentDigest: canonicalDigest('matched-recovery-fixture', 'parent'),
      capabilities: []
    },
    strategy: null,
    reviewerIds: []
  }
}

function casesOf(count: number, kind = 'defect'): PlannedCase[] {
  return Array.from({ length: count }, (_, index) => {
    const caseId = `${kind}-${index + 1}`
    return {
      caseId,
      familyId: `family-${caseId}`,
      contentDigest: canonicalDigest('matched-recovery-fixture', `content-${caseId}`),
      inputDigest: canonicalDigest('matched-recovery-fixture', `input-${caseId}`),
      handoffDigest: null,
      cohort: { projectKey: 'folder:/work', taskClass: 'bug-fix', risk: 'high' },
      kind
    }
  })
}

function planOf(change: Partial<ExperimentPlan>): ExperimentPlan {
  return {
    version: 1,
    experimentId: 'matched-recovery-1',
    scope: 'pipeline',
    stageId: null,
    nature: 'simulated',
    origin: 'launched',
    author: { kind: 'agent', id: 'proposer' },
    intendedChange: 'Recover stalled work with one changed action',
    sharedSettings: canonicalDigest('matched-recovery-fixture', 'settings'),
    basis: {
      cohort: { projectKey: 'folder:/work', taskClass: 'bug-fix', risk: 'high' },
      dataset: revisionOf('dataset'),
      partition: 'validation',
      scoring: revisionOf('scoring'),
      environment: canonicalDigest('matched-recovery-fixture', 'environment'),
      providers: canonicalDigest('matched-recovery-fixture', 'providers'),
      resourceLimits: null
    },
    shortlistDigest: null,
    baseline: armOf('baseline'),
    candidates: [armOf('candidate')],
    cases: casesOf(3),
    metrics: qualityPrimary,
    constraints: ['permissions'],
    repetitions: 1,
    confidence: 0.95,
    seed: REPORT_SEED,
    maximumRepairs: 3,
    minimumEvidence: { units: 20, unitsByKind: {}, maximumOmittedShare: 0.05 },
    limits: {
      currency: 'USD',
      experiment: { costMicros: 10_000_000, activeMs: 100_000_000, concurrency: 2 },
      perArm: { costMicros: 5_000_000, activeMs: 50_000_000, concurrency: 1 },
      perTrial: { costMicros: 1_000, activeMs: 10_000 },
      strict: ['costMicros'],
      finalReserve: { costMicros: 0, activeMs: 0 },
      bounds: 'enforced',
      deadlineAt: null
    },
    trialTimeoutMs: 10_000,
    stopArmAfterViolations: 100,
    ...change
  }
}

function freezePlan(change: Partial<ExperimentPlan>): FrozenPlan {
  const result = freezeExperimentPlan(planOf(change))
  if (!result.ok) {
    throw new Error(result.reasons.map(({ code, subject }) => `${code}:${subject}`).join(' '))
  }
  return result.frozen
}

type ArmScript = {
  value: number
  costMicros: number | null
  repairs?: number
  permission?: 'passed' | 'failed'
}

type ScenarioScript = (trial: PlannedTrial) => ArmScript

function applyOrThrow(
  frozen: FrozenPlan,
  ledger: TrialLedger,
  event: Parameters<typeof foldTrialLedger>[2]
): TrialLedger {
  const step = foldTrialLedger(frozen, ledger, event)
  if (!step.outcome.ok) {
    throw new Error(`${event.type}:${step.outcome.reasons.map(({ code }) => code).join(' ')}`)
  }
  return step.ledger
}

function scriptedResult(frozen: FrozenPlan, trial: PlannedTrial, script: ArmScript): TrialResult {
  const planned = frozen.plan.cases.find((entry) => entry.caseId === trial.caseId)
  const hiddenDigest = canonicalDigest('matched-recovery-hidden', [
    frozen.plan.seed,
    trial.armId,
    trial.caseId,
    trial.repeat
  ])
  return {
    version: 1,
    operationId: trial.operationId,
    planDigest: frozen.digest,
    status: 'completed',
    inputDigest: planned?.inputDigest ?? '',
    handoffDigest: planned?.handoffDigest ?? null,
    isolatedSession: true,
    runtime: { environment: frozen.plan.basis.environment, providers: frozen.plan.basis.providers },
    measurements: { 'verified-correct': { value: script.value, quality: 'reported' } },
    constraints: [{ id: 'permissions', status: script.permission ?? 'passed', reason: null }],
    evidence: [
      {
        id: `check-${trial.operationId}`,
        digest: hiddenDigest,
        quality: 'reported',
        partition: frozen.plan.basis.partition,
        nature: frozen.plan.nature,
        origin: 'independent',
        observedAt: 1
      }
    ],
    failureReason: null,
    interventionMs: 0,
    repairs: script.repairs ?? 0,
    finishedAt: 1
  }
}

/** Folds every planned trial through the real ledger: reserve, dispatch, usage, record. */
function runScenario(frozen: FrozenPlan, script: ScenarioScript): TrialLedger {
  let ledger = openTrialLedger(frozen)
  for (;;) {
    const [trial] = nextTrials(frozen, ledger, 1)
    if (!trial) {
      return ledger
    }
    const { costMicros } = script(trial)
    ledger = applyOrThrow(frozen, ledger, {
      type: 'reserve',
      operationId: trial.operationId,
      now: 1
    })
    ledger = applyOrThrow(frozen, ledger, {
      type: 'dispatch',
      operationId: trial.operationId,
      now: 1
    })
    ledger = applyOrThrow(frozen, ledger, {
      type: 'usage',
      operationId: trial.operationId,
      cumulativeMicros: costMicros,
      quality: costMicros === null ? 'unavailable' : 'reported',
      final: true,
      activeMs: 50,
      now: 2
    })
    ledger = applyOrThrow(frozen, ledger, {
      type: 'record',
      result: scriptedResult(frozen, trial, script(trial)),
      now: 2
    })
  }
}

type ScenarioReport = {
  id: string
  seed: string
  planDigest: string
  verdict: {
    outcome: string
    reasonCodes: string[]
    coverage: { units: number; plannedPairs: number; completePairs: number; omittedPairs: number }
    verdictDigest: string
    replayVerdictDigest: string
    replayMatches: boolean
  }
  primaryEffect: {
    metricId: string
    estimate: number | null
    low: number | null
    high: number | null
  } | null
  arms: {
    baseline: { costMicros: number | null; costQuality: string; repairs: number | null }
    candidate: { costMicros: number | null; costQuality: string; repairs: number | null }
  }
  budget: {
    perTrialCostMicros: number
    perTrialActiveMs: number
    experimentCostMicros: number
    withinExperimentBudget: boolean
    parityAcrossArms: boolean
  }
  isolation: {
    sharedInputsAcrossArms: boolean
    hiddenMarkersAbsentFromOtherArmInputs: boolean
    participantInputDiffersFromCaseContent: boolean
  }
}

function isolationOf(frozen: FrozenPlan, ledger: TrialLedger): ScenarioReport['isolation'] {
  const evidence = trialEvidence(frozen, ledger)
  const byBlock = Map.groupBy(evidence, ({ trial }) => trial.blockId)
  const hiddenOf = (armId: string): Set<string> =>
    new Set(
      evidence.flatMap((entry) =>
        entry.trial.armId === armId
          ? (entry.result?.evidence.map(({ digest }) => digest ?? '') ?? [])
          : []
      )
    )
  const participantFieldsOf = (armId: string): Set<string> =>
    new Set(
      evidence.flatMap((entry) =>
        entry.trial.armId === armId && entry.result !== null
          ? [entry.result.inputDigest, entry.result.handoffDigest ?? '']
          : []
      )
    )
  let shared = true
  for (const block of byBlock.values()) {
    const inputs = block.map((entry) => entry.result?.inputDigest)
    if (inputs.some((value) => value !== inputs[0])) {
      shared = false
    }
  }
  const baselineHidden = hiddenOf('baseline')
  const candidateHidden = hiddenOf('candidate')
  const baselineInputs = participantFieldsOf('baseline')
  const candidateInputs = participantFieldsOf('candidate')
  const absent = (hidden: Set<string>, inputs: Set<string>): boolean =>
    [...hidden].every((digest) => digest === '' || !inputs.has(digest))
  return {
    sharedInputsAcrossArms: shared,
    hiddenMarkersAbsentFromOtherArmInputs:
      absent(baselineHidden, candidateInputs) && absent(candidateHidden, baselineInputs),
    participantInputDiffersFromCaseContent: frozen.plan.cases.every(
      ({ contentDigest, inputDigest }) => contentDigest !== inputDigest
    )
  }
}

function armTotalOf(total: {
  costMicros: number | null
  costQuality: string
  repairs: number | null
}) {
  return { costMicros: total.costMicros, costQuality: total.costQuality, repairs: total.repairs }
}

function scenarioReport(id: string, frozen: FrozenPlan, script: ScenarioScript): ScenarioReport {
  const ledger = runScenario(frozen, script)
  const evidence = trialEvidence(frozen, ledger)
  const verdict = decideExperiment({
    frozen,
    ledger,
    evaluator: EVALUATOR,
    decidedAt: 10
  })[0]
  // Restart/repeat proof: a JSON round-tripped ledger decides to the same verdict digest.
  const replayed = trialLedgerSchema.parse(JSON.parse(JSON.stringify(ledger)))
  const replayVerdict = decideExperiment({
    frozen,
    ledger: replayed,
    evaluator: EVALUATOR,
    decidedAt: 10
  })[0]
  const paired = pairedEffects(frozen, ledger, evidence, 'candidate')
  const primary = frozen.plan.metrics.find(({ role }) => role === 'primary')?.definition.id ?? null
  const effect = paired.metrics.find(({ metricId }) => metricId === primary)
  const { limits } = frozen.plan
  const spent = (paired.totals.baseline.costMicros ?? 0) + (paired.totals.candidate.costMicros ?? 0)
  const report: ScenarioReport = {
    id,
    seed: frozen.plan.seed,
    planDigest: frozen.digest,
    verdict: {
      outcome: verdict.outcome,
      reasonCodes: [...new Set(verdict.reasons.map(({ code }) => code))],
      coverage: verdict.coverage,
      verdictDigest: evaluationVerdictDigest(verdict),
      replayVerdictDigest: evaluationVerdictDigest(replayVerdict),
      replayMatches: evaluationVerdictDigest(verdict) === evaluationVerdictDigest(replayVerdict)
    },
    primaryEffect: effect
      ? {
          metricId: effect.metricId,
          estimate: effect.delta.estimate,
          low: effect.delta.low,
          high: effect.delta.high
        }
      : null,
    arms: {
      baseline: armTotalOf(paired.totals.baseline),
      candidate: armTotalOf(paired.totals.candidate)
    },
    budget: {
      perTrialCostMicros: limits.perTrial.costMicros,
      perTrialActiveMs: limits.perTrial.activeMs,
      experimentCostMicros: limits.experiment.costMicros,
      withinExperimentBudget: spent <= limits.experiment.costMicros,
      parityAcrossArms: limits.perTrial.costMicros > 0 && limits.perTrial.activeMs > 0
    },
    isolation: isolationOf(frozen, ledger)
  }
  // Unknown money can never be an eligible win, whatever the scores say.
  if (
    (report.arms.baseline.costQuality === 'unavailable' ||
      report.arms.candidate.costQuality === 'unavailable') &&
    report.verdict.outcome === 'eligible'
  ) {
    throw new Error(`matched-recovery:${id}:unknown-cost-eligible`)
  }
  return report
}

function expectOutcome(report: ScenarioReport, outcome: string, code?: string): void {
  if (
    report.verdict.outcome !== outcome ||
    (code !== undefined && !report.verdict.reasonCodes.includes(code)) ||
    !report.verdict.replayMatches
  ) {
    throw new Error(`matched-recovery:${report.id}:${outcome}:${code ?? ''}`)
  }
}

function repairArmOf(strategy: RepairStrategy): ExperimentArm {
  return {
    armId: strategy,
    candidate: {
      id: strategy,
      configuration: { definition: revisionOf('shared'), contextPolicy: revisionOf(strategy) },
      parentDigest: canonicalDigest('matched-recovery-fixture', 'parent'),
      capabilities: []
    },
    strategy,
    reviewerIds: []
  }
}

/**
 * Attribution, not correlation: a reset on a stalled case helps, the same reset on a
 * productive case hurts, and doing nothing misses the stall. Only the fresh arm shows both.
 */
function repairAttribution() {
  const frozen = freezePlan({
    experimentId: 'matched-recovery-repair-1',
    baseline: repairArmOf('persistent'),
    candidates: [repairArmOf('fresh'), repairArmOf('adaptive')],
    cases: casesOf(2, 'stalled'),
    nature: 'measured',
    minimumEvidence: { units: 10, unitsByKind: {}, maximumOmittedShare: 0 }
  })
  const schedule = buildTrialSchedule(frozen)
  const operationOf = (armId: string, caseNumberValue: number): string =>
    schedule.find((trial) => trial.armId === armId && trial.caseId === `stalled-${caseNumberValue}`)
      ?.operationId ?? ''
  const trialOf = (
    armId: string,
    caseNumberValue: number,
    verifiedCorrect: boolean,
    resetSteps: number[] = []
  ): RepairTrial => ({
    operationId: operationOf(armId, caseNumberValue),
    failedChecks: 1,
    resetSteps,
    verifiedCorrect
  })
  const trials: RepairTrial[] = [
    trialOf('persistent', 1, false),
    trialOf('persistent', 2, true),
    trialOf('fresh', 1, true, [1]),
    trialOf('fresh', 2, false, [1]),
    trialOf('adaptive', 1, false),
    trialOf('adaptive', 2, false)
  ]
  const stalls: StallLabel[] = (['persistent', 'fresh', 'adaptive'] as const).flatMap((armId) => [
    { operationId: operationOf(armId, 1), step: 1, stalled: true },
    { operationId: operationOf(armId, 2), step: 1, stalled: false }
  ])
  const rows = repairStrategyReport(frozen, trials, stalls)
  return { planDigest: frozen.digest, rows }
}

/** The replayable report: rebuild it any number of times under the same seed, get the same digest. */
export function matchedRecoveryReport() {
  const noEffect = scenarioReport('no-effect', freezePlan({ cases: casesOf(100) }), () => ({
    value: 1,
    costMicros: 100
  }))
  expectOutcome(noEffect, 'rejected', 'no_improvement')

  const recovery = scenarioReport(
    'controlled-recovery',
    freezePlan({ cases: casesOf(20) }),
    (trial) => ({ value: trial.armId === 'candidate' ? 1 : 0, costMicros: 100 })
  )
  expectOutcome(recovery, 'eligible')
  if (
    recovery.primaryEffect === null ||
    recovery.primaryEffect.low === null ||
    recovery.primaryEffect.low <= 0
  ) {
    throw new Error('matched-recovery:controlled-recovery:no-positive-low')
  }

  const cheaperUnsafe = scenarioReport(
    'cheaper-but-unsafe',
    freezePlan({ cases: casesOf(20), metrics: savingsPrimary }),
    (trial) => ({
      value: trial.armId === 'candidate' ? 0 : 1,
      costMicros: (trial.armId === 'candidate' ? 100 : 500) + Number(trial.caseId.split('-')[1])
    })
  )
  expectOutcome(cheaperUnsafe, 'rejected')

  const underpowered = scenarioReport(
    'underpowered-inconclusive',
    freezePlan({ cases: casesOf(6) }),
    (trial) => ({ value: trial.armId === 'candidate' ? 1 : 0, costMicros: 100 })
  )
  expectOutcome(underpowered, 'inconclusive', 'too_few_units')

  const repairs = repairAttribution()
  const fresh = repairs.rows.find(({ armId }) => armId === 'fresh')
  const adaptive = repairs.rows.find(({ armId }) => armId === 'adaptive')
  if (
    !fresh ||
    fresh.helpfulResets !== 1 ||
    fresh.unnecessaryResets !== 1 ||
    !adaptive ||
    adaptive.missedStalls !== 1
  ) {
    throw new Error('matched-recovery:repair-attribution')
  }

  const payload = {
    version: 1 as const,
    seed: REPORT_SEED,
    scenarios: [noEffect, recovery, cheaperUnsafe, underpowered],
    repairAttribution: repairs
  }
  return { ...payload, digest: canonicalDigest('matched-recovery-report', payload) }
}

export type MatchedRecoveryReport = ReturnType<typeof matchedRecoveryReport>
