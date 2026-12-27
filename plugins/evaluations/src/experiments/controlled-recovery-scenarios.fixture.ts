import { evaluationVerdictDigest } from '../evidence/evaluation-verdict'
import type { FrozenPlan } from './experiment-plan'
import { decideExperiment } from './experiment-verdict'
import { budgetParityOf } from './matched-recovery-report'
import { EVALUATOR } from './matched-recovery-runtime'
import { pairedEffects } from './paired-effects'
import { trialEvidence } from './trial-ledger'
import { buildTrialSchedule } from './trial-schedule'
import {
  armAccounting,
  outcomeOf,
  runExecutorScenario,
  type ArmAccounting
} from './controlled-recovery-executor.fixture'
import type { ScenarioParts } from './controlled-recovery-fixtures.fixture'

/** Test-only scenario summaries: folds one executed plan into its verdict report row. */
type ArmSummary = ArmAccounting & {
  costMicros: number | null
  costQuality: string
  repairs: number | null
}

export type ScenarioSummary = {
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
    relation: string
    estimate: number | null
    low: number | null
    high: number | null
  } | null
  arms: { baseline: ArmSummary; candidate: ArmSummary }
  budget: {
    perTrialCostMicros: number
    perTrialActiveMs: number
    experimentCostMicros: number
    withinExperimentBudget: boolean
    parityAcrossArms: boolean
  }
  gaps: { unavailableTrials: number; omittedPairs: number }
  isolation: { trialsWithIsolationPassed: number; trialsTotal: number }
}

export async function runScenarioSummary(id: string, frozen: FrozenPlan, parts: ScenarioParts) {
  const { ledger, outcomes } = await runExecutorScenario(frozen, parts)
  const schedule = buildTrialSchedule(frozen)
  const unavailableTrial = schedule.find(
    (trial) => outcomeOf(outcomes, trial.operationId).unavailable !== null
  )
  if (unavailableTrial) {
    const reason = outcomeOf(outcomes, unavailableTrial.operationId).unavailable
    throw new Error(`controlled-recovery:${id}:executor-unavailable:${reason}`)
  }
  const evidence = trialEvidence(frozen, ledger)
  const verdict = decideExperiment({
    frozen,
    ledger,
    evaluator: EVALUATOR,
    decidedAt: Date.now()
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
  const armSummaryOf = (armId: 'baseline' | 'candidate'): ArmSummary => {
    const total = armId === 'baseline' ? paired.totals.baseline : paired.totals.candidate
    return {
      ...armAccounting(schedule, outcomes, armId),
      costMicros: total.costMicros,
      costQuality: total.costQuality,
      repairs: total.repairs
    }
  }
  const isolationPassed = schedule.filter(
    (trial) => outcomeOf(outcomes, trial.operationId).isolatedPassed
  ).length
  const summary: ScenarioSummary = {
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
          relation: effect.effect.relation,
          estimate: effect.delta.estimate,
          low: effect.delta.low,
          high: effect.delta.high
        }
      : null,
    arms: { baseline: armSummaryOf('baseline'), candidate: armSummaryOf('candidate') },
    budget: {
      perTrialCostMicros: limits.perTrial.costMicros,
      perTrialActiveMs: limits.perTrial.activeMs,
      experimentCostMicros: limits.experiment.costMicros,
      withinExperimentBudget: parity.withinExperimentBudget,
      parityAcrossArms: parity.parityAcrossArms
    },
    gaps: { unavailableTrials: 0, omittedPairs: verdict.coverage.omittedPairs },
    isolation: { trialsWithIsolationPassed: isolationPassed, trialsTotal: schedule.length }
  }
  if (!parity.parityAcrossArms && summary.verdict.outcome === 'eligible') {
    throw new Error(`controlled-recovery:${id}:unknown-cost-eligible`)
  }
  return { summary, verdict, outcomes }
}

export function expectOutcome(summary: ScenarioSummary, outcome: string, code?: string): void {
  if (
    summary.verdict.outcome !== outcome ||
    (code !== undefined && !summary.verdict.reasonCodes.includes(code))
  ) {
    const { coverage } = summary.verdict
    throw new Error(
      `controlled-recovery:${summary.id}:expected-${outcome}${code === undefined ? '' : `:${code}`}` +
        `:actual-${summary.verdict.outcome}:${summary.verdict.reasonCodes.join(',')}` +
        `:coverage-units-${coverage.units}/${coverage.plannedPairs}:complete-${coverage.completePairs}:omitted-${coverage.omittedPairs}` +
        `:primary-${summary.primaryEffect?.metricId ?? 'none'}:${summary.primaryEffect?.relation ?? 'none'}:${summary.primaryEffect?.estimate ?? 'null'}`
    )
  }
}
