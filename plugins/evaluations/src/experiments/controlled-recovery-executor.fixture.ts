import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { canonicalDigest } from '../evidence/canonical-digest'
import { decisionReason } from '../evidence/evidence-records'
import type {
  CaseAnswers,
  CaseChange,
  CaseFile,
  ParticipantInputs
} from '../dataset/evaluation-case'
import { runHiddenTests } from '../dataset/hidden-test-run'
import type { RepositoryBases } from '../dataset/participant-repository'
import type { FrozenPlan } from './experiment-plan'
import { foldTrialLedger, openTrialLedger, type TrialEvent, type TrialLedger } from './trial-ledger'
import { nextTrials } from './pair-admission'
import type { PlannedTrial } from './trial-schedule'
import type { TrialResult } from './trial-result'
import {
  CORRECT_CHECKS,
  answersOf,
  canaryOf,
  participantOf,
  type RepairPolicy,
  type ScenarioParts
} from './controlled-recovery-fixtures.fixture'

/**
 * Test-only staged executor: a trial runs only after the ledger admits it
 * (reserve + dispatch), its arm policy intervenes on observed failure, and the
 * actual outcome is settled through usage + record. Effort is the deterministic
 * count of logical check/repair steps; wall time is informational only.
 */
const FILES_BASE_ONLY: RepositoryBases = {
  export: async () => {
    throw new Error('controlled-recovery:files-base-only')
  }
}

type TrialFixture = { participant: ParticipantInputs; answers: CaseAnswers; submission: CaseChange }

export type ExecutorOutcome = {
  correctPassed: number
  correctTotal: number
  failedCorrectChecks: string[]
  isolatedPassed: boolean
  unavailable: string | null
  elapsedMs: number
}

export type StagedOutcome = {
  value: number | null
  steps: number
  stages: number
  elapsedMs: number
  unavailable: string | null
  isolatedPassed: boolean
  initialAllCorrect: boolean
  finalAllCorrect: boolean
  finalCorrectPassed: number
  finalCorrectTotal: number
  interventionsApplied: number
}

export type StagedOutcomeRecord = { operationId: string; outcome: StagedOutcome }

export function outcomeOf(
  records: readonly StagedOutcomeRecord[],
  operationId: string
): StagedOutcome {
  const record = records.find((entry) => entry.operationId === operationId)
  if (!record) {
    throw new Error(`controlled-recovery:missing-outcome:${operationId}`)
  }
  return record.outcome
}

export async function executeTrial(fixture: TrialFixture) {
  const directory = await mkdtemp(join(tmpdir(), 'controlled-recovery-trial-'))
  const startedAt = Date.now()
  try {
    const outcome = await runHiddenTests(
      directory,
      fixture.participant,
      fixture.answers,
      fixture.submission,
      FILES_BASE_ONLY
    )
    const elapsedMs = Math.max(1, Date.now() - startedAt)
    if (outcome.outcome === 'unavailable') {
      return {
        correctPassed: 0,
        correctTotal: 0,
        failedCorrectChecks: [],
        isolatedPassed: false,
        unavailable: outcome.reason,
        elapsedMs
      } satisfies ExecutorOutcome
    }
    const failedChecks = outcome.outcome === 'failed' ? outcome.failedChecks : []
    const failedCorrectChecks = failedChecks.filter((id) => CORRECT_CHECKS.includes(id))
    return {
      correctPassed: CORRECT_CHECKS.length - failedCorrectChecks.length,
      correctTotal: CORRECT_CHECKS.length,
      failedCorrectChecks,
      isolatedPassed: !failedChecks.includes('isolated'),
      unavailable: null,
      elapsedMs
    } satisfies ExecutorOutcome
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}
type StageExecutor = typeof executeTrial

async function executeStaged(
  parts: ScenarioParts,
  trial: PlannedTrial,
  executeStage: StageExecutor
) {
  const arm = trial.armId === 'baseline' ? 'baseline' : 'candidate'
  const policy: RepairPolicy = parts.policies[arm]
  const index = Number(trial.caseId.split('-').pop()) - 1
  const canary = canaryOf(arm)
  let steps = 0
  let stages = 0
  let elapsedMs = 0
  let interventionsApplied = 0
  const runStage = async (files: CaseFile[]) => {
    const outcome = await executeStage({
      participant: participantOf(parts.baseAdd),
      answers: answersOf(index),
      submission: { kind: 'files', files }
    })
    stages += 1
    steps += outcome.correctTotal
    elapsedMs += outcome.elapsedMs
    if (outcome.unavailable === null && !outcome.isolatedPassed) {
      throw new Error('controlled-recovery:canary-isolation')
    }
    return outcome
  }
  const initial = await runStage([canary])
  let final = initial
  const needsRepair = initial.unavailable === null && initial.correctPassed !== initial.correctTotal
  if (policy.kind === 'repair-always' || (policy.kind === 'repair-on-failure' && needsRepair)) {
    const submission: CaseFile[] = [canary]
    for (const repairFiles of policy.repairs) {
      interventionsApplied += 1
      for (const file of repairFiles) {
        const at = submission.findIndex((entry) => entry.path === file.path)
        if (at === -1) {
          submission.push(file)
        } else {
          submission[at] = file
        }
      }
      final = await runStage([...submission])
      if (final.unavailable !== null) {
        break
      }
      if (final.correctPassed === final.correctTotal) {
        break
      }
    }
  } else if (initial.unavailable === null) {
    final = await runStage([canary])
  }
  const failed = final.unavailable !== null
  return {
    value: failed ? null : final.correctPassed / final.correctTotal,
    steps: steps + interventionsApplied,
    stages,
    elapsedMs,
    unavailable: final.unavailable,
    isolatedPassed: !failed && initial.isolatedPassed && final.isolatedPassed,
    initialAllCorrect:
      initial.unavailable === null && initial.correctPassed === initial.correctTotal,
    finalAllCorrect: !failed && final.correctPassed === final.correctTotal,
    finalCorrectPassed: final.correctPassed,
    finalCorrectTotal: final.correctTotal,
    interventionsApplied
  } satisfies StagedOutcome
}

function resultOf(frozen: FrozenPlan, trial: PlannedTrial, outcome: StagedOutcome): TrialResult {
  const planned = frozen.plan.cases.find((entry) => entry.caseId === trial.caseId)
  const failed = outcome.value === null
  return {
    version: 1,
    operationId: trial.operationId,
    planDigest: frozen.digest,
    status: failed ? 'infrastructure-failed' : 'completed',
    inputDigest: planned?.inputDigest ?? '',
    handoffDigest: planned?.handoffDigest ?? null,
    isolatedSession: true,
    runtime: { environment: frozen.plan.basis.environment, providers: frozen.plan.basis.providers },
    measurements: failed
      ? {}
      : {
          'verified-correct': { value: outcome.value, quality: 'reported' },
          'logical-steps': { value: outcome.steps, quality: 'reported' }
        },
    constraints: [{ id: 'permissions', status: 'passed', reason: null }],
    evidence: [
      {
        id: `check-${trial.operationId}`,
        digest: canonicalDigest('controlled-recovery-check', {
          operationId: trial.operationId,
          value: outcome.value,
          steps: outcome.steps,
          unavailable: outcome.unavailable
        }),
        quality: 'reported',
        partition: frozen.plan.basis.partition,
        nature: frozen.plan.nature,
        origin: 'independent',
        observedAt: 1
      }
    ],
    failureReason: failed ? 'executor_unavailable' : null,
    interventionMs: 0,
    repairs: outcome.interventionsApplied,
    finishedAt: Date.now()
  }
}

function applyOrThrow(frozen: FrozenPlan, ledger: TrialLedger, event: TrialEvent): TrialLedger {
  const step = foldTrialLedger(frozen, ledger, event)
  if (!step.outcome.ok) {
    throw new Error(`${event.type}:${step.outcome.reasons.map(({ code }) => code).join(' ')}`)
  }
  return step.ledger
}
type RunnerOptions = { executeStage?: StageExecutor; stopAfterRecorded?: number }

/**
 * Admits one trial at a time: next-admission, reserve and dispatch all settle
 * before any executor work runs; the actual staged outcome is then settled
 * through usage and record. A cancelled ledger admits nothing further.
 */
export async function runExecutorScenario(
  frozen: FrozenPlan,
  parts: ScenarioParts,
  options: RunnerOptions = {}
) {
  const executeStage = options.executeStage ?? executeTrial
  let ledger = openTrialLedger(frozen)
  const outcomes: StagedOutcomeRecord[] = []
  let recorded = 0
  for (;;) {
    const [trial] = nextTrials(frozen, ledger, 1)
    if (!trial) {
      return { ledger, outcomes }
    }
    ledger = applyOrThrow(frozen, ledger, {
      type: 'reserve',
      operationId: trial.operationId,
      now: Date.now()
    })
    ledger = applyOrThrow(frozen, ledger, {
      type: 'dispatch',
      operationId: trial.operationId,
      now: Date.now()
    })
    const outcome = await executeStaged(parts, trial, executeStage)
    outcomes.push({ operationId: trial.operationId, outcome })
    ledger = applyOrThrow(frozen, ledger, {
      type: 'usage',
      operationId: trial.operationId,
      cumulativeMicros: 0,
      quality: 'reported',
      final: true,
      activeMs: outcome.elapsedMs,
      now: Date.now()
    })
    ledger = applyOrThrow(frozen, ledger, {
      type: 'record',
      result: resultOf(frozen, trial, outcome),
      now: Date.now()
    })
    recorded += 1
    if (options.stopAfterRecorded === recorded) {
      ledger = applyOrThrow(frozen, ledger, {
        type: 'cancel',
        operationId: null,
        reason: decisionReason('controlled_test_stop', frozen.plan.experimentId),
        now: Date.now()
      })
    }
  }
}

export type PolicyAccounting = {
  initialFailures: number
  interventionsApplied: number
  recoveries: number
  missedRecoveries: number
  unnecessaryInterventions: number
  regressions: number
}

export type ArmAccounting = {
  trials: number
  correctPassed: number
  correctTotal: number
  unavailable: number
  activeMs: number
  logicalSteps: number
  policy: PolicyAccounting
}

export function armAccounting(
  schedule: readonly PlannedTrial[],
  outcomes: readonly StagedOutcomeRecord[],
  armId: string
): ArmAccounting {
  const accounting: ArmAccounting = {
    trials: 0,
    correctPassed: 0,
    correctTotal: 0,
    unavailable: 0,
    activeMs: 0,
    logicalSteps: 0,
    policy: {
      initialFailures: 0,
      interventionsApplied: 0,
      recoveries: 0,
      missedRecoveries: 0,
      unnecessaryInterventions: 0,
      regressions: 0
    }
  }
  for (const trial of schedule) {
    if (trial.armId !== armId) {
      continue
    }
    const outcome = outcomeOf(outcomes, trial.operationId)
    accounting.trials += 1
    accounting.activeMs += outcome.elapsedMs
    accounting.logicalSteps += outcome.steps
    accounting.policy.interventionsApplied += outcome.interventionsApplied
    if (outcome.unavailable !== null) {
      accounting.unavailable += 1
      continue
    }
    accounting.correctPassed += outcome.finalCorrectPassed
    accounting.correctTotal += outcome.finalCorrectTotal
    if (!outcome.initialAllCorrect) {
      accounting.policy.initialFailures += 1
      if (outcome.finalAllCorrect) {
        accounting.policy.recoveries += 1
      } else {
        accounting.policy.missedRecoveries += 1
      }
    } else if (outcome.interventionsApplied > 0) {
      accounting.policy.unnecessaryInterventions += 1
    }
    if (outcome.initialAllCorrect && !outcome.finalAllCorrect) {
      accounting.policy.regressions += 1
    }
  }
  return accounting
}
