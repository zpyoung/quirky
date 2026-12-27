import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it, onTestFinished } from 'vitest'
import { canonicalDigest } from '../evidence/canonical-digest'
import { readableRecords } from '../records/readable-records.fixture'
import { EvaluationsDb } from '../store/evaluations-db'
import {
  cancelDryRunAdmission,
  decideAdmission,
  readHostOptOut,
  recordDryRunAdmission,
  snapshotOf,
  writeHostOptOut
} from '../deployments/deployment-admission'
import { freezeDeploymentPlan } from '../deployments/deployment-plan'
import { qualificationBlockers } from '../deployments/qualification'
import {
  approveLiveTrial,
  assignUnit,
  deploymentKey,
  loadDeployment,
  openDeployment,
  qualifyDeployment,
  recordOutcome,
  rollbackDeployment
} from '../deployments/deployment-store'
import {
  CONTROLLED_BASELINE_REF,
  CONTROLLED_CANDIDATE_REF,
  CONTROLLED_CONTEXT_POLICY,
  CONTROLLED_DEPLOYMENT_ID,
  CONTROLLED_PROJECT_KEY,
  controlledDeploymentPlanFile
} from './controlled-recovery-qualification.fixture'
import { decideExperiment } from './experiment-verdict'
import { EVALUATOR } from './matched-recovery-runtime'
import type { EvaluationVerdict } from '../evidence/evaluation-verdict'
import { executeTrial, runExecutorScenario } from './controlled-recovery-executor.fixture'
import {
  BUGGY_ADD,
  FIXED_ADD,
  OBSERVE_POLICY,
  RECOVERY_CANDIDATE_POLICY,
  SHORTCUT_ADD,
  answersOf,
  armOf,
  canaryOf,
  casesFor,
  freezePlan,
  participantOf,
  qualityMetrics,
  type ScenarioParts
} from './controlled-recovery-fixtures.fixture'

let recoveryVerdict: EvaluationVerdict

beforeAll(async () => {
  const miniPlan = freezePlan({
    experimentId: 'controlled-recovery-mini-1',
    baseline: armOf('baseline', CONTROLLED_BASELINE_REF),
    candidates: [armOf('candidate', CONTROLLED_CANDIDATE_REF)],
    cases: casesFor(10, 'defect'),
    metrics: qualityMetrics,
    minimumUnits: 10
  })
  const miniParts: ScenarioParts = {
    kind: 'defect',
    baseAdd: BUGGY_ADD,
    policies: { baseline: OBSERVE_POLICY, candidate: RECOVERY_CANDIDATE_POLICY }
  }
  const mini = await runExecutorScenario(miniPlan, miniParts)
  recoveryVerdict = decideExperiment({
    frozen: miniPlan,
    ledger: mini.ledger,
    evaluator: EVALUATOR,
    decidedAt: Date.now()
  })[0]
  if (recoveryVerdict.outcome !== 'eligible') {
    throw new Error(
      `controlled-recovery:mini-recovery:actual-${recoveryVerdict.outcome}:${recoveryVerdict.reasons.map(({ code }) => code).join(',')}`
    )
  }
}, 300_000)

describe('controlled recovery qualification (real command executor)', () => {
  it('pins exact configuration identity to the cohort and keeps it non-active', () => {
    const frozen = freezeDeploymentPlan(controlledDeploymentPlanFile())
    if (!frozen.ok) {
      throw new Error('controlled-recovery:test-plan-refused')
    }
    const { plan } = frozen.frozen
    const verdict = recoveryVerdict
    expect(verdict.candidate.configurationDigest).toBe(plan.candidateDigest)
    expect(verdict.baseline.configurationDigest).toBe(plan.priorDigest)
    expect(qualificationBlockers(plan, verdict, 5_000).map(({ code }) => code)).toEqual([
      'evidence_simulated'
    ])
    const tamperedDigest = canonicalDigest('controlled-recovery-tamper', { threshold: 4 })
    const tamperedVerdict = {
      ...verdict,
      candidate: { ...verdict.candidate, configurationDigest: tamperedDigest }
    }
    const tamperedCodes = qualificationBlockers(plan, tamperedVerdict, 5_000).map(
      ({ code }) => code
    )
    expect(tamperedCodes).toContain('deployment_candidate_changed')
    expect(tamperedCodes).toContain('evidence_simulated')
    const staleCodes = qualificationBlockers(plan, verdict, 200_000).map(({ code }) => code)
    expect(staleCodes).toContain('deployment_approval_expired')
    const refrozen = freezeDeploymentPlan(controlledDeploymentPlanFile())
    if (!refrozen.ok) {
      throw new Error('controlled-recovery:test-refreeze-refused')
    }
    expect(refrozen.frozen.digest).toBe(frozen.frozen.digest)
  })

  it('proves cancel, duplicate, shadow, rollback, restart, outage kill and retained history', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'controlled-recovery-lifecycle-'))
    const profileDirectory = mkdtempSync(join(tmpdir(), 'controlled-recovery-profile-'))
    onTestFinished(() => rmSync(directory, { recursive: true, force: true }))
    onTestFinished(() => rmSync(profileDirectory, { recursive: true, force: true }))
    const frozen = freezeDeploymentPlan(controlledDeploymentPlanFile())
    if (!frozen.ok) {
      throw new Error('controlled-recovery:test-plan-refused')
    }
    const { plan } = frozen.frozen
    const reviewer = plan.reviewer.actor
    const verdict = recoveryVerdict
    const key = deploymentKey(CONTROLLED_PROJECT_KEY, CONTROLLED_DEPLOYMENT_ID)

    const first = new EvaluationsDb(directory)
    const records = readableRecords(first)
    expect(openDeployment(records, CONTROLLED_PROJECT_KEY, frozen.frozen, 1_000, null)).toEqual({
      ok: true,
      isNew: true
    })
    const opened = loadDeployment(records, key)?.state
    expect(opened?.phase).toBe('shadow')
    expect(opened?.selectionDigest).toBe(plan.priorDigest)
    expect(opened?.selectionDigest).not.toBe(plan.candidateDigest)
    expect(openDeployment(records, CONTROLLED_PROJECT_KEY, frozen.frozen, 1_100, null)).toEqual({
      ok: true,
      isNew: false
    })

    const tamperedFile = {
      ...controlledDeploymentPlanFile(),
      candidate: {
        ...controlledDeploymentPlanFile().candidate,
        configuration: {
          ...controlledDeploymentPlanFile().candidate.configuration,
          contextPolicy: {
            ...CONTROLLED_CONTEXT_POLICY,
            digest: canonicalDigest('controlled-recovery-tamper', { threshold: 4 })
          }
        }
      }
    }
    const tamperedFrozen = freezeDeploymentPlan(tamperedFile)
    if (!tamperedFrozen.ok) {
      throw new Error('controlled-recovery:test-tamper-refused')
    }
    const changedOpen = openDeployment(
      records,
      CONTROLLED_PROJECT_KEY,
      tamperedFrozen.frozen,
      1_200,
      null
    )
    expect(changedOpen.ok).toBe(false)
    if (!changedOpen.ok) {
      expect(changedOpen.reasons.map(({ code }) => code)).toContain('deployment_changed')
    }

    const qualified = qualifyDeployment(records, key, verdict, reviewer, 5_000)
    expect(qualified.ok).toBe(false)
    if (!qualified.ok) {
      const codes = qualified.reasons.map(({ code }) => code)
      expect(codes).toContain('evidence_simulated')
      expect(codes).not.toContain('deployment_candidate_changed')
    }
    for (const at of [5_100, 5_200]) {
      const approval = approveLiveTrial(records, key, reviewer, at, false)
      expect(approval.ok).toBe(false)
      if (!approval.ok) {
        expect(approval.reasons.map(({ code }) => code)).toContain('deployment_not_qualified')
      }
    }
    expect(loadDeployment(records, key)?.state.phase).toBe('shadow')

    expect(cancelDryRunAdmission(records, key, 'controlled-op-1', 5_300)).toMatchObject({
      ok: true,
      isNew: true
    })
    expect(cancelDryRunAdmission(records, key, 'controlled-op-1', 5_400)).toMatchObject({
      ok: true,
      isNew: false
    })

    expect(assignUnit(records, key, 'unit-1', reviewer, 6_000, null, false)).toMatchObject({
      ok: true,
      assignment: { arm: 'shadow' }
    })
    expect(assignUnit(records, key, 'unit-2', reviewer, 6_100, null, false)).toMatchObject({
      ok: true,
      assignment: { arm: 'shadow' }
    })
    expect(
      recordOutcome(records, key, 'unit-1', { kind: 'passed', costMicros: 0 }, reviewer, 6_300)
    ).toEqual({
      ok: true,
      isNew: true
    })
    expect(rollbackDeployment(records, key, reviewer, 6_500)).toEqual({ ok: true, isNew: true })
    expect(rollbackDeployment(records, key, reviewer, 6_600)).toEqual({ ok: true, isNew: false })
    expect(
      recordOutcome(records, key, 'unit-2', { kind: 'passed', costMicros: 0 }, reviewer, 6_700)
    ).toEqual({
      ok: true,
      isNew: true
    })
    const rolledBack = loadDeployment(records, key)?.state
    expect(rolledBack?.phase).toBe('rolled-back')
    expect(rolledBack?.selectionDigest).toBe(plan.priorDigest)
    expect(
      rolledBack?.assignments.find(({ unitId }) => unitId === 'unit-2')?.outcome?.afterRollback
    ).toBe(true)
    expect(rolledBack?.events.map(({ type }) => type)).toEqual(
      expect.arrayContaining(['opened', 'assigned', 'outcome', 'rolled-back'])
    )
    const lateAssign = assignUnit(records, key, 'unit-3', reviewer, 6_800, null, false)
    expect(lateAssign.ok).toBe(false)
    if (!lateAssign.ok) {
      expect(lateAssign.reasons.map(({ code }) => code)).toContain('deployment_stopped')
    }
    const cancelledReplay = recordDryRunAdmission(records, key, {
      operationId: 'controlled-op-1',
      unitId: 'unit-1',
      now: 6_900,
      observation: null,
      hasActiveCorrection: false,
      hostOptedOut: false,
      verdict
    })
    expect(cancelledReplay.ok).toBe(false)
    expect(cancelledReplay.reasons.map(({ code }) => code)).toContain('deployment_stopped')
    first.close()

    const reopened = new EvaluationsDb(directory)
    onTestFinished(() => reopened.close())
    const records2 = readableRecords(reopened)
    const restarted = loadDeployment(records2, key)?.state
    expect(restarted?.phase).toBe('rolled-back')
    expect(restarted?.events.map(({ type }) => type)).toEqual(
      expect.arrayContaining(['opened', 'assigned', 'outcome', 'rolled-back'])
    )
    expect(cancelDryRunAdmission(records2, key, 'controlled-op-1', 7_000)).toMatchObject({
      ok: true,
      isNew: false
    })

    const outageDb = new EvaluationsDb(null)
    const outageRecords = readableRecords(outageDb)
    expect(
      openDeployment(outageRecords, CONTROLLED_PROJECT_KEY, frozen.frozen, 1_000, null)
    ).toEqual({ ok: true, isNew: true })
    outageDb.close()
    expect(
      await writeHostOptOut(
        profileDirectory,
        CONTROLLED_PROJECT_KEY,
        CONTROLLED_DEPLOYMENT_ID,
        reviewer.id,
        7_100
      )
    ).toBe(true)
    expect(
      await readHostOptOut(profileDirectory, CONTROLLED_PROJECT_KEY, CONTROLLED_DEPLOYMENT_ID)
    ).toBe(true)
    const disabled = decideAdmission({
      unitId: 'unit-1',
      now: 7_200,
      observation: null,
      hasActiveCorrection: false,
      hostOptedOut: true,
      verdict,
      snapshot: restarted ? snapshotOf(restarted) : null
    })
    expect(disabled.reasons.map(({ code }) => code)).toContain('deployment_disabled')
    const disabledApproval = approveLiveTrial(records2, key, reviewer, 7_300, true)
    expect(disabledApproval.ok).toBe(false)
    if (!disabledApproval.ok) {
      expect(disabledApproval.reasons.map(({ code }) => code)).toContain('deployment_disabled')
    }
  })

  it('passes the reference baseline against the corrected oracle independently', async () => {
    const reference = await executeTrial({
      participant: participantOf(FIXED_ADD),
      answers: answersOf(0),
      submission: { kind: 'files', files: [canaryOf('candidate')] }
    })
    expect(reference).toMatchObject({
      correctPassed: 2,
      correctTotal: 2,
      isolatedPassed: true,
      unavailable: null
    })
    const partial = await executeTrial({
      participant: participantOf(SHORTCUT_ADD),
      answers: answersOf(0),
      submission: { kind: 'files', files: [canaryOf('candidate')] }
    })
    expect(partial.correctPassed).toBe(1)
    expect(partial.failedCorrectChecks).toEqual(['correct-negative'])
  }, 120_000)

  it('executes nothing beyond a cancelled allowance', async () => {
    const frozen = freezePlan({
      experimentId: 'controlled-cancel-1',
      baseline: armOf('baseline', CONTROLLED_BASELINE_REF),
      candidates: [armOf('candidate', CONTROLLED_CANDIDATE_REF)],
      cases: casesFor(3, 'defect'),
      metrics: qualityMetrics,
      minimumUnits: 3
    })
    const parts: ScenarioParts = {
      kind: 'defect',
      baseAdd: BUGGY_ADD,
      policies: { baseline: OBSERVE_POLICY, candidate: RECOVERY_CANDIDATE_POLICY }
    }
    let stageCalls = 0
    const { ledger, outcomes } = await runExecutorScenario(frozen, parts, {
      stopAfterRecorded: 2,
      executeStage: async (fixture) => {
        stageCalls += 1
        return executeTrial(fixture)
      }
    })
    expect(ledger.phase).toBe('cancelled')
    expect(outcomes).toHaveLength(2)
    expect(stageCalls).toBe(outcomes.reduce((sum, entry) => sum + entry.outcome.stages, 0))
    expect(stageCalls).toBeLessThan(12)
  }, 120_000)
})
