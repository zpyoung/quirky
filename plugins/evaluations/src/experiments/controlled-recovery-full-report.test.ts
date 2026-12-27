import { writeFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { canonicalDigest } from '../evidence/canonical-digest'
import { configurationDigest } from '../evidence/evidence-records'
import {
  CONTROLLED_BASELINE_REF,
  CONTROLLED_CANDIDATE_REF,
  controlledRecoveryQualification,
  type ControlledQualification
} from './controlled-recovery-qualification.fixture'

/**
 * Full controlled report on the dedicated CI path only: runs the complete staged
 * qualification and publishes controlled-recovery-report.json. Skipped on ordinary
 * evaluations runs; .github/workflows/controlled-recovery.yml sets the env flag.
 */
const runFull = process.env.CONTROLLED_RECOVERY_FULL === '1'

describe.skipIf(!runFull)('controlled recovery full report', () => {
  let qualification: ControlledQualification

  beforeAll(async () => {
    qualification = await controlledRecoveryQualification()
  }, 1_200_000)

  const scenarioOf = (id: string) => qualification.report.scenarios.find((entry) => entry.id === id)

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
    expect(report.thirdRun.slice20Outcome).toBe('inconclusive')
    expect(report.thirdRun.slice20ReasonCodes).toContain('primary_unproven')
    expect(report.thirdRun.slice20Relation).toBe('uncertain')
    expect(report.thirdRun.slice20Estimate).toBe(-0.5)
    expect(report.canaryIsolation.leakControlRefused).toBe(true)
    expect(report.canaryIsolation.trialsWithIsolationPassed).toBe(
      report.canaryIsolation.trialsTotal
    )
    expect(report.canaryIsolation.trialsTotal).toBeGreaterThan(0)

    const { digest, ...payload } = report
    expect(canonicalDigest('controlled-recovery-report', payload)).toBe(digest)
    // The dedicated controlled-recovery workflow publishes this build as the report artifact.
    const artifactPath = process.env.CONTROLLED_RECOVERY_REPORT
    if (artifactPath) {
      writeFileSync(
        artifactPath,
        `${JSON.stringify(
          {
            seed: report.seed,
            scope: report.provenance.scope,
            revision: process.env.GITHUB_SHA ?? 'unknown',
            headSha: process.env.QUIRKY_PR_HEAD_SHA || process.env.GITHUB_SHA || 'unknown',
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
})
