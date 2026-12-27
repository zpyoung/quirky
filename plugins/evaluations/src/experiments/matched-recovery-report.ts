import { isCompleteQuality, type BudgetQuality } from '@quirky/plugin-sdk/budget-reservations'
import { canonicalDigest } from '../evidence/canonical-digest'
import { evaluationVerdictDigest } from '../evidence/evaluation-verdict'
import type { ExperimentArm, FrozenPlan, RepairStrategy } from './experiment-plan'
import { decideExperiment } from './experiment-verdict'
import {
  REPORT_SEED,
  EVALUATOR,
  revisionOf,
  savingsPrimary,
  casesOf,
  freezePlan,
  runScenario,
  ledgerRestartReport,
  type ScenarioScript
} from './matched-recovery-runtime'
import { preparationIsolation } from './matched-recovery-preparation'
import { pairedEffects } from './paired-effects'
import { repairStrategyReport, type RepairTrial, type StallLabel } from './repair-report'
import { trialEvidence } from './trial-ledger'
import { buildTrialSchedule } from './trial-schedule'

/**
 * Seeded, offline, budget-matched recovery comparisons (FAB-80). Every scenario is frozen,
 * run through the real trial ledger and decided by the real verdict path, then reduced to
 * digests, codes, counts and amounts: no case text, prompt, answer or hidden-test material
 * can appear in the report. Preparation isolation lives in matched-recovery-preparation,
 * the seeded runtime in matched-recovery-runtime. Nothing launches a trial, spends money
 * or enables a policy; the same seed always rebuilds the same report.
 */
type ScenarioReport = {
  id: string
  seed: string
  planDigest: string
  verdict: {
    outcome: string
    reasonCodes: string[]
    coverage: { units: number; plannedPairs: number; completePairs: number; omittedPairs: number }
    verdictDigest: string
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
}

/**
 * Budget parity needs both arms measured completely. Unknown spend is never read as zero:
 * it proves neither parity nor staying inside the experiment budget.
 */
export function budgetParityOf(
  baseline: { costMicros: number | null; costQuality: BudgetQuality },
  candidate: { costMicros: number | null; costQuality: BudgetQuality },
  experimentCostMicros: number
): { parityAcrossArms: boolean; withinExperimentBudget: boolean } {
  if (
    baseline.costMicros === null ||
    candidate.costMicros === null ||
    !isCompleteQuality(baseline.costQuality) ||
    !isCompleteQuality(candidate.costQuality)
  ) {
    return { parityAcrossArms: false, withinExperimentBudget: false }
  }
  return {
    parityAcrossArms: true,
    withinExperimentBudget: baseline.costMicros + candidate.costMicros <= experimentCostMicros
  }
}

function armTotalOf(total: {
  costMicros: number | null
  costQuality: BudgetQuality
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
  const paired = pairedEffects(frozen, ledger, evidence, 'candidate')
  const primary = frozen.plan.metrics.find(({ role }) => role === 'primary')?.definition.id ?? null
  const effect = paired.metrics.find(({ metricId }) => metricId === primary)
  const { limits } = frozen.plan
  const parity = budgetParityOf(
    paired.totals.baseline,
    paired.totals.candidate,
    limits.experiment.costMicros
  )
  const report: ScenarioReport = {
    id,
    seed: frozen.plan.seed,
    planDigest: frozen.digest,
    verdict: {
      outcome: verdict.outcome,
      reasonCodes: [...new Set(verdict.reasons.map(({ code }) => code))],
      coverage: verdict.coverage,
      verdictDigest: evaluationVerdictDigest(verdict)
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
      withinExperimentBudget: parity.withinExperimentBudget,
      parityAcrossArms: parity.parityAcrossArms
    }
  }
  // Unknown money can never be an eligible win, whatever the scores say.
  if (!parity.parityAcrossArms && report.verdict.outcome === 'eligible') {
    throw new Error(`matched-recovery:${id}:unknown-cost-eligible`)
  }
  return report
}

function expectOutcome(report: ScenarioReport, outcome: string, code?: string): void {
  if (
    report.verdict.outcome !== outcome ||
    (code !== undefined && !report.verdict.reasonCodes.includes(code))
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
    nature: 'simulated',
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
  return {
    provenance: { nature: 'simulated' as const, synthetic: true as const },
    planDigest: frozen.digest,
    rows
  }
}

/** The replayable report: rebuild it any number of times under the same seed, get the same digest. */
export async function matchedRecoveryReport() {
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

  const restart = ledgerRestartReport()
  if (
    !restart.restartVerdictMatches ||
    !restart.resetAttemptChargedOnce ||
    !restart.duplicateUsageChargedOnce ||
    !restart.perTrialWithinCap ||
    !restart.perArmWithinCap ||
    !restart.experimentWithinCap
  ) {
    throw new Error('matched-recovery:ledger-restart')
  }
  const preparation = await preparationIsolation()
  if (
    !preparation.sameAllowedBaseline ||
    !preparation.baselineContainsOwnCanary ||
    !preparation.candidateContainsOwnCanary ||
    !preparation.foreignCanariesAbsentBothDirections ||
    !preparation.hiddenCanaryAbsentBothArms ||
    !preparation.intentionalLeakRefused
  ) {
    throw new Error('matched-recovery:preparation-isolation')
  }

  const payload = {
    version: 1 as const,
    provenance: {
      nature: 'simulated' as const,
      synthetic: true as const,
      scope: 'offline-fixture-report' as const
    },
    seed: REPORT_SEED,
    scenarios: [noEffect, recovery, cheaperUnsafe, underpowered],
    repairAttribution: repairs,
    ledgerRestart: restart,
    preparationIsolation: preparation
  }
  return { ...payload, digest: canonicalDigest('matched-recovery-report', payload) }
}

export type MatchedRecoveryReport = Awaited<ReturnType<typeof matchedRecoveryReport>>
