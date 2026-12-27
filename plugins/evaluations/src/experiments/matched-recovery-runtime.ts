import { COST_UNIT, type EvaluationMetric } from '../evidence/evidence-records'
import { canonicalDigest } from '../evidence/canonical-digest'
import { evaluationVerdictDigest } from '../evidence/evaluation-verdict'
import {
  experimentArms,
  freezeExperimentPlan,
  type ExperimentArm,
  type ExperimentPlan,
  type FrozenPlan,
  type PlannedCase,
  type PlannedMetric
} from './experiment-plan'
import { decideExperiment } from './experiment-verdict'
import { nextTrials } from './pair-admission'
import { armUsage, trialUsage } from './trial-budget'
import { experimentUsage, foldTrialLedger, openTrialLedger, type TrialLedger } from './trial-ledger'
import { trialLedgerSchema } from './trial-ledger-schema'
import type { TrialResult } from './trial-result'
import { buildTrialSchedule, type PlannedTrial } from './trial-schedule'

/**
 * Shared seeded-runtime for the matched-recovery report: plan construction, scripted
 * trials folded through the real ledger, and the stored-ledger reset/restart section.
 * Everything here is deterministic and offline; nothing launches or spends.
 */
export const REPORT_SEED = 'matched-recovery-seed-1'
export const EVALUATOR = { kind: 'plugin', id: 'matched-recovery-fixture' } as const
export const revisionOf = (id: string) => ({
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
export const savingsPrimary: PlannedMetric[] = [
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

export function casesOf(count: number, kind = 'defect'): PlannedCase[] {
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

export function freezePlan(change: Partial<ExperimentPlan>): FrozenPlan {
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

export type ScenarioScript = (trial: PlannedTrial) => ArmScript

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
export function runScenario(frozen: FrozenPlan, script: ScenarioScript): TrialLedger {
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

export type LedgerRestartReport = {
  provenance: { nature: 'simulated'; synthetic: true }
  planDigest: string
  verdictDigest: string
  restartVerdictMatches: boolean
  resetAttemptChargedOnce: boolean
  duplicateUsageChargedOnce: boolean
  perTrialWithinCap: boolean
  perArmWithinCap: boolean
  experimentWithinCap: boolean
}

/**
 * A real reset and a real restart, on the stored ledger: one candidate trial is dispatched,
 * reset before any charge (released, back in line as attempt two), and the reset is taken
 * across a schema round-trip of the stored ledger in the restarted run. The straight run
 * never serializes. Both must decide identically, the reset trial must be charged exactly
 * once across its two attempts, a duplicated delayed usage event after recording must not
 * charge again, and every trial, arm and the experiment must stay inside its own cap.
 */
export function ledgerRestartReport(): LedgerRestartReport {
  const frozen = freezePlan({
    experimentId: 'matched-recovery-restart-1',
    cases: casesOf(2)
  })
  const script: ScenarioScript = (trial) => ({
    value: trial.armId === 'candidate' ? 1 : 0,
    costMicros: 100
  })
  const run = (restartAtReset: boolean): { ledger: TrialLedger; resetId: string } => {
    let ledger = openTrialLedger(frozen)
    let resetId = ''
    for (;;) {
      const [trial] = nextTrials(frozen, ledger, 1)
      if (!trial) {
        return { ledger, resetId }
      }
      if (trial.armId === 'candidate' && resetId === '') {
        resetId = trial.operationId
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
        if (restartAtReset) {
          ledger = trialLedgerSchema.parse(JSON.parse(JSON.stringify(ledger)))
        }
        ledger = applyOrThrow(frozen, ledger, {
          type: 'not-sent',
          operationId: trial.operationId,
          now: 2
        })
        continue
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
        quality: 'reported',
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
  const straight = run(false)
  const restarted = run(true)
  const digestOfRun = (ledger: TrialLedger): string =>
    evaluationVerdictDigest(
      decideExperiment({ frozen, ledger, evaluator: EVALUATOR, decidedAt: 10 })[0]
    )
  const { plan } = frozen
  const { resetId } = restarted
  const resetUsage = trialUsage(restarted.ledger.budget, plan.experimentId, resetId, 2)
  const beforeDuplicate = JSON.stringify(experimentUsage(restarted.ledger))
  const duplicated = foldTrialLedger(frozen, restarted.ledger, {
    type: 'usage',
    operationId: resetId,
    cumulativeMicros: 100,
    quality: 'reported',
    final: true,
    activeMs: 50,
    now: 3
  }).ledger
  const duplicateUsageChargedOnce =
    JSON.stringify(experimentUsage(duplicated)) === beforeDuplicate &&
    trialUsage(duplicated.budget, plan.experimentId, resetId, 2).costMicros === 100
  const schedule = buildTrialSchedule(frozen)
  const perTrialWithinCap = schedule.every((trial) => {
    const usage = trialUsage(
      duplicated.budget,
      plan.experimentId,
      trial.operationId,
      duplicated.trials[trial.operationId].attempt
    )
    return (
      usage.costMicros !== null &&
      usage.costMicros <= plan.limits.perTrial.costMicros &&
      (usage.elapsedMs === null || usage.elapsedMs <= plan.limits.perTrial.activeMs)
    )
  })
  const perArmWithinCap = experimentArms(plan).every(({ armId }) => {
    const usage = armUsage(plan, duplicated.budget, armId)
    return (
      usage.costMicros !== null &&
      usage.costMicros <= plan.limits.perArm.costMicros &&
      (usage.elapsedMs === null || usage.elapsedMs <= plan.limits.perArm.activeMs)
    )
  })
  const experiment = experimentUsage(duplicated)
  return {
    provenance: { nature: 'simulated', synthetic: true },
    planDigest: frozen.digest,
    verdictDigest: digestOfRun(straight.ledger),
    restartVerdictMatches: digestOfRun(straight.ledger) === digestOfRun(restarted.ledger),
    resetAttemptChargedOnce: resetUsage.costMicros === 100,
    duplicateUsageChargedOnce,
    perTrialWithinCap,
    perArmWithinCap,
    experimentWithinCap:
      experiment !== null &&
      experiment.spentMicros !== null &&
      experiment.spentMicros <= plan.limits.experiment.costMicros
  }
}
