import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it, onTestFinished } from 'vitest'
import { canonicalDigest } from '../evidence/canonical-digest'
import { configurationDigest } from '../evidence/evidence-records'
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
  controlledRecoveryQualification,
  type ControlledQualification
} from './controlled-recovery-qualification.fixture'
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

let qualification: ControlledQualification

beforeAll(async () => {
  qualification = await controlledRecoveryQualification()
}, 1_200_000)

const scenarioOf = (id: string) => qualification.report.scenarios.find((entry) => entry.id === id)

describe('controlled recovery qualification (real command executor)', () => {
  it('decides recovery, no-effect, cheaper-regression and underpowered from executed checks', () => {
    const { report } = qualification
    expect(report.provenance).toEqual({
      nature: 'simulated',
      synthetic: true,
      scope: 'controlled-disposable-command-tasks',
      executor: 'runHiddenTests',
      modelSessions: 0,
      paidSpendMicros: 0,
      productionEvidence: false
    })
    expect(report.versions.node).toBe(process.version)
    expect(report.configurations.baseline.configurationDigest).toBe(
      configurationDigest(CONTROLLED_BASELINE_REF.configuration)
    )
    expect(report.configurations.candidate.configurationDigest).toBe(
      configurationDigest(CONTROLLED_CANDIDATE_REF.configuration)
    )
    expect(report.deployment.active).toBe(false)
    expect(report.deployment.candidateDigest).toBe(
      configurationDigest(CONTROLLED_CANDIDATE_REF.configuration)
    )
    expect(report.deployment.priorDigest).toBe(
      configurationDigest(CONTROLLED_BASELINE_REF.configuration)
    )

    const recovery = scenarioOf('controlled-recovery')
    expect(recovery).toMatchObject({
      verdict: { outcome: 'eligible', coverage: { units: 20, completePairs: 20, omittedPairs: 0 } }
    })
    expect(recovery?.primaryEffect?.low).toBeGreaterThan(0)
    expect(recovery?.arms.baseline.correctPassed).toBe(0)
    expect(recovery?.arms.baseline.correctTotal).toBe(40)
    expect(recovery?.arms.candidate.correctPassed).toBe(40)
    expect(recovery?.arms.baseline.logicalSteps).toBe(80)
    expect(recovery?.arms.candidate.logicalSteps).toBe(100)
    expect(recovery?.arms.candidate.policy).toMatchObject({
      initialFailures: 20,
      interventionsApplied: 20,
      recoveries: 20,
      missedRecoveries: 0
    })
    expect(recovery?.arms.baseline.policy).toMatchObject({
      interventionsApplied: 0,
      missedRecoveries: 20
    })

    const noEffect = scenarioOf('no-effect')
    expect(noEffect?.verdict.outcome).toBe('rejected')
    expect(noEffect?.verdict.reasonCodes).toContain('no_improvement')
    expect(noEffect?.arms.baseline.correctPassed).toBe(200)
    expect(noEffect?.arms.candidate.correctPassed).toBe(200)
    expect(noEffect?.arms.candidate.policy.interventionsApplied).toBe(0)
    expect(noEffect?.arms.candidate.logicalSteps).toBe(400)

    const cheaper = scenarioOf('cheaper-but-unsafe')
    expect(cheaper?.verdict.outcome).toBe('rejected')
    expect(cheaper?.verdict.reasonCodes).toContain('metric_worse')
    expect(cheaper?.arms.baseline.correctPassed).toBe(128)
    expect(cheaper?.arms.candidate.correctPassed).toBe(64)
    expect(cheaper?.arms.baseline.logicalSteps).toBe(512)
    expect(cheaper?.arms.candidate.logicalSteps).toBe(320)
    expect(cheaper?.arms.baseline.policy.recoveries).toBe(64)
    expect(cheaper?.arms.candidate.policy.missedRecoveries).toBe(64)

    const underpowered = scenarioOf('underpowered-inconclusive')
    expect(underpowered?.verdict.outcome).toBe('inconclusive')
    expect(underpowered?.verdict.reasonCodes).toContain('too_few_units')

    for (const scenario of report.scenarios) {
      expect(scenario.budget.parityAcrossArms).toBe(true)
      expect(scenario.budget.withinExperimentBudget).toBe(true)
      expect(scenario.arms.baseline.costMicros).toBe(0)
      expect(scenario.arms.candidate.costMicros).toBe(0)
      expect(scenario.arms.baseline.costQuality).toBe('reported')
      expect(scenario.arms.candidate.costQuality).toBe('reported')
      expect(scenario.gaps.unavailableTrials).toBe(0)
    }
    expect(report.thirdRun).toMatchObject({
      firstOutcome: 'eligible',
      secondOutcome: 'eligible',
      thirdOutcome: 'rejected',
      baselineCorrectPassed: 128,
      candidateCorrectPassed: 64,
      baselineLogicalSteps: 256,
      candidateLogicalSteps: 320
    })
    expect(report.thirdRun.thirdReasonCodes).toContain('metric_worse')
    expect(report.canaryIsolation.leakControlRefused).toBe(true)
    expect(report.canaryIsolation.trialsWithIsolationPassed).toBe(
      report.canaryIsolation.trialsTotal
    )
    expect(report.canaryIsolation.trialsTotal).toBeGreaterThan(0)

    const { digest, ...payload } = report
    expect(canonicalDigest('controlled-recovery-report', payload)).toBe(digest)
    // CI publishes this build as the machine-readable controlled report (plugin-kit).
    const artifactPath = process.env.CONTROLLED_RECOVERY_REPORT
    if (artifactPath) {
      writeFileSync(
        artifactPath,
        `${JSON.stringify(
          {
            seed: report.seed,
            scope: report.provenance.scope,
            revision: process.env.GITHUB_SHA ?? 'unknown',
            digest: report.digest,
            provenance: report.provenance,
            report
          },
          null,
          2
        )}\n`
      )
    }
  })
  it('pins exact configuration identity to the cohort and keeps it non-active', () => {
    const frozen = freezeDeploymentPlan(qualification.deploymentPlanFile)
    if (!frozen.ok) {
      throw new Error('controlled-recovery:test-plan-refused')
    }
    const { plan } = frozen.frozen
    const verdict = qualification.recoveryVerdict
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
    const refrozen = freezeDeploymentPlan(qualification.deploymentPlanFile)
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
    const frozen = freezeDeploymentPlan(qualification.deploymentPlanFile)
    if (!frozen.ok) {
      throw new Error('controlled-recovery:test-plan-refused')
    }
    const { plan } = frozen.frozen
    const reviewer = plan.reviewer.actor
    const verdict = qualification.recoveryVerdict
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
      ...qualification.deploymentPlanFile,
      candidate: {
        ...qualification.deploymentPlanFile.candidate,
        configuration: {
          ...qualification.deploymentPlanFile.candidate.configuration,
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
