import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { canonicalDigest } from '../evidence/canonical-digest'
import { runHiddenTests } from '../dataset/hidden-test-run'
import type { RepositoryBases } from '../dataset/participant-repository'
import type { CaseAnswers, CaseChange, ParticipantInputs } from '../dataset/evaluation-case'
import type { FrozenPlan } from './experiment-plan'
import { foldTrialLedger, openTrialLedger, type TrialEvent, type TrialLedger } from './trial-ledger'
import { nextTrials } from './pair-admission'
import { buildTrialSchedule, type PlannedTrial } from './trial-schedule'
import type { TrialResult } from './trial-result'
import {
  CHECKS,
  answersOf,
  participantOf,
  type ScenarioParts
} from './controlled-recovery-fixtures'

/**
 * Runs fixture trials through the real command executor and folds the outcomes through
 * the actual trial ledger. Money stays truthfully zero; elapsed active time is measured.
 */
const FILES_BASE_ONLY: RepositoryBases = {
  export: async () => {
    throw new Error('controlled-recovery:files-base-only')
  }
}

type TrialFixture = { participant: ParticipantInputs; answers: CaseAnswers; submission: CaseChange }
export type ExecutorOutcome = {
  value: number | null
  failedChecks: string[]
  unavailable: string | null
  elapsedMs: number
  isolatedPassed: boolean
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
        value: null,
        failedChecks: [],
        unavailable: outcome.reason,
        elapsedMs,
        isolatedPassed: false
      } satisfies ExecutorOutcome
    }
    const failedChecks = outcome.outcome === 'failed' ? outcome.failedChecks : []
    return {
      value: (CHECKS.length - failedChecks.length) / CHECKS.length,
      failedChecks,
      unavailable: null,
      elapsedMs,
      isolatedPassed: !failedChecks.includes('isolated')
    } satisfies ExecutorOutcome
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

function fixtureFor(parts: ScenarioParts, trial: PlannedTrial): TrialFixture {
  const index = Number(trial.caseId.split('-').pop()) - 1
  return {
    participant: participantOf(parts.baseAdd),
    answers: answersOf(parts.kind, index),
    submission: {
      kind: 'files',
      files: trial.armId === 'baseline' ? parts.baselineChange : parts.candidateChange
    }
  }
}

function resultOf(
  frozen: FrozenPlan,
  trial: PlannedTrial,
  outcome: ExecutorOutcome,
  withTime: boolean
): TrialResult {
  const planned = frozen.plan.cases.find((entry) => entry.caseId === trial.caseId)
  const failed = outcome.value === null
  const measurements: TrialResult['measurements'] = failed
    ? {}
    : { 'verified-correct': { value: outcome.value, quality: 'reported' } }
  if (withTime && outcome.value !== null) {
    measurements['active-ms'] = { value: outcome.elapsedMs, quality: 'reported' }
  }
  return {
    version: 1,
    operationId: trial.operationId,
    planDigest: frozen.digest,
    status: failed ? 'infrastructure-failed' : 'completed',
    inputDigest: planned?.inputDigest ?? '',
    handoffDigest: planned?.handoffDigest ?? null,
    isolatedSession: true,
    runtime: { environment: frozen.plan.basis.environment, providers: frozen.plan.basis.providers },
    measurements,
    constraints: [{ id: 'permissions', status: 'passed', reason: null }],
    evidence: [
      {
        id: `check-${trial.operationId}`,
        digest: canonicalDigest('controlled-recovery-check', {
          operationId: trial.operationId,
          failedChecks: outcome.failedChecks,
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
    repairs: 0,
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

export async function runExecutorScenario(
  frozen: FrozenPlan,
  parts: ScenarioParts,
  withTime: boolean
) {
  const schedule = buildTrialSchedule(frozen)
  const outcomes: Record<string, ExecutorOutcome> = {}
  for (const trial of schedule) {
    outcomes[trial.operationId] = await executeTrial(fixtureFor(parts, trial))
  }
  let ledger = openTrialLedger(frozen)
  for (;;) {
    const [trial] = nextTrials(frozen, ledger, 1)
    if (!trial) {
      return { ledger, outcomes }
    }
    const outcome = outcomes[trial.operationId]
    if (!outcome) {
      throw new Error(`controlled-recovery:missing-outcome:${trial.operationId}`)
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
      result: resultOf(frozen, trial, outcome, withTime),
      now: Date.now()
    })
  }
}

export type ArmAccounting = {
  trials: number
  checksPassed: number
  checksTotal: number
  unavailable: number
  activeMs: number
}

export function armAccounting(
  schedule: readonly PlannedTrial[],
  outcomes: Record<string, ExecutorOutcome>,
  armId: string
): ArmAccounting {
  const accounting: ArmAccounting = {
    trials: 0,
    checksPassed: 0,
    checksTotal: 0,
    unavailable: 0,
    activeMs: 0
  }
  for (const trial of schedule) {
    if (trial.armId !== armId) {
      continue
    }
    const outcome = outcomes[trial.operationId]
    accounting.trials += 1
    accounting.activeMs += outcome.elapsedMs
    if (outcome.unavailable !== null) {
      accounting.unavailable += 1
      continue
    }
    accounting.checksTotal += CHECKS.length
    accounting.checksPassed += CHECKS.length - outcome.failedChecks.length
  }
  return accounting
}
