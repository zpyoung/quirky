import { canonicalDigest } from '../evidence/canonical-digest'
import { COST_UNIT, type EvaluationMetric } from '../evidence/evidence-records'
import {
  freezeExperimentPlan,
  type ExperimentArm,
  type ExperimentPlan,
  type FrozenPlan,
  type PlannedCase
} from './experiment-plan'
import { nextTrials } from './pair-admission'
import { foldTrialLedger, openTrialLedger, type TrialEvent, type TrialLedger } from './trial-ledger'
import type { TrialResult } from './trial-result'
import type { PlannedTrial } from './trial-schedule'

export const fixtureDigest = (name: string): string => canonicalDigest('fixture', name)

const revision = (id: string) => ({ id, revision: 1, digest: fixtureDigest(id) })

export const correctRepair: EvaluationMetric = {
  id: 'verified-correct',
  unit: 'share',
  direction: 'maximize',
  tolerance: 0.05,
  limit: null,
  category: 'quality',
  range: { min: 0, max: 1 }
}

export const trialCost: EvaluationMetric = {
  id: 'cost',
  unit: COST_UNIT,
  direction: 'minimize',
  tolerance: 0,
  limit: null,
  category: 'cost',
  range: null
}

export function fixtureArm(armId: string, change: Partial<ExperimentArm> = {}): ExperimentArm {
  return {
    armId,
    candidate: {
      id: armId,
      configuration: { definition: revision(`definition-${armId}`), contextPolicy: null },
      parentDigest: fixtureDigest('parent'),
      capabilities: []
    },
    strategy: null,
    reviewerIds: [],
    ...change
  }
}

export function fixtureCases(count: number, change: Partial<PlannedCase> = {}): PlannedCase[] {
  return Array.from({ length: count }, (_, index) => {
    const caseId = `${change.kind ?? 'defect'}-${index + 1}`
    return {
      caseId,
      familyId: `family-${caseId}`,
      contentDigest: fixtureDigest(`content-${caseId}`),
      inputDigest: fixtureDigest(`input-${caseId}`),
      handoffDigest: null,
      cohort: { projectKey: 'folder:/work', taskClass: 'bug-fix', risk: 'high' },
      kind: 'defect',
      ...change
    }
  })
}

/** Primary quality, observed cost, one required check and room for every trial. */
export function fixturePlan(change: Partial<ExperimentPlan> = {}): ExperimentPlan {
  return {
    version: 1,
    experimentId: 'experiment-1',
    scope: 'pipeline',
    stageId: null,
    nature: 'simulated',
    origin: 'launched',
    author: { kind: 'agent', id: 'proposer' },
    intendedChange: 'Start a new session after a failed check',
    sharedSettings: fixtureDigest('settings'),
    basis: {
      cohort: { projectKey: 'folder:/work', taskClass: 'bug-fix', risk: 'high' },
      dataset: revision('dataset'),
      partition: 'validation',
      scoring: revision('scoring'),
      environment: fixtureDigest('environment'),
      providers: fixtureDigest('providers'),
      resourceLimits: null
    },
    shortlistDigest: null,
    baseline: fixtureArm('baseline'),
    candidates: [fixtureArm('candidate')],
    cases: fixtureCases(3),
    metrics: [
      { definition: correctRepair, role: 'primary', caseKinds: null, failureValue: 0 },
      { definition: trialCost, role: 'observed', caseKinds: null, failureValue: null }
    ],
    constraints: ['permissions'],
    repetitions: 1,
    confidence: 0.95,
    seed: 'seed-1',
    maximumRepairs: 3,
    minimumEvidence: { units: 1, unitsByKind: {}, maximumOmittedShare: 0.1 },
    limits: {
      currency: 'USD',
      experiment: { costMicros: 1_000_000, activeMs: 10_000_000, concurrency: 2 },
      perArm: { costMicros: 500_000, activeMs: 5_000_000, concurrency: 1 },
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

export function freezeFixture(change: Partial<ExperimentPlan> = {}): FrozenPlan {
  const result = freezeExperimentPlan(fixturePlan(change))
  if (!result.ok) {
    throw new Error(result.reasons.map(({ code, subject }) => `${code}:${subject}`).join(' '))
  }
  return result.frozen
}

export function fixtureResult(
  { plan, digest }: FrozenPlan,
  { operationId, caseId }: PlannedTrial,
  change: Partial<TrialResult> = {}
): TrialResult {
  const planned = plan.cases.find((entry) => entry.caseId === caseId)
  return {
    version: 1,
    operationId,
    planDigest: digest,
    status: 'completed',
    inputDigest: planned?.inputDigest ?? '',
    handoffDigest: planned?.handoffDigest ?? null,
    isolatedSession: true,
    runtime: { environment: plan.basis.environment, providers: plan.basis.providers },
    measurements: { 'verified-correct': { value: 1, quality: 'reported' } },
    constraints: [{ id: 'permissions', status: 'passed', reason: null }],
    evidence: [
      {
        id: `check-${operationId}`,
        digest: null,
        quality: 'reported',
        partition: plan.basis.partition,
        nature: plan.nature,
        origin: 'independent',
        observedAt: 1
      }
    ],
    failureReason: null,
    interventionMs: 0,
    repairs: 0,
    finishedAt: 1,
    ...change
  }
}

export const scored = (value: number): Partial<TrialResult> => ({
  measurements: { 'verified-correct': { value, quality: 'reported' } }
})

/** Folds one event and fails loudly when it is refused. */
export function applyOrThrow(
  frozen: FrozenPlan,
  ledger: TrialLedger,
  event: TrialEvent
): TrialLedger {
  const step = foldTrialLedger(frozen, ledger, event)
  if (!step.outcome.ok) {
    throw new Error(`${event.type}:${step.outcome.reasons.map(({ code }) => code).join(' ')}`)
  }
  return step.ledger
}

export function sendTrial(
  frozen: FrozenPlan,
  ledger: TrialLedger,
  { operationId }: PlannedTrial,
  now = 1
): TrialLedger {
  const reserved = applyOrThrow(frozen, ledger, { type: 'reserve', operationId, now })
  return applyOrThrow(frozen, reserved, { type: 'dispatch', operationId, now })
}

/** Scripted workers: `score` says how each trial ends, and `cost` what it spent, or null. */
export function runFixture(
  frozen: FrozenPlan,
  score: (trial: PlannedTrial) => Partial<TrialResult>,
  cost: (trial: PlannedTrial) => number | null = () => 100
): TrialLedger {
  let ledger = openTrialLedger(frozen)
  for (;;) {
    const [trial] = nextTrials(frozen, ledger, 1)
    if (!trial) {
      return ledger
    }
    const cumulativeMicros = cost(trial)
    ledger = applyOrThrow(frozen, sendTrial(frozen, ledger, trial), {
      type: 'usage',
      operationId: trial.operationId,
      cumulativeMicros,
      quality: cumulativeMicros === null ? 'unavailable' : 'reported',
      final: true,
      activeMs: 50,
      now: 2
    })
    ledger = applyOrThrow(frozen, ledger, {
      type: 'record',
      result: fixtureResult(frozen, trial, score(trial)),
      now: 2
    })
  }
}
