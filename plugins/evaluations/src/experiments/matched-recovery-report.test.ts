import { writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { canonicalDigest } from '../evidence/canonical-digest'
import { budgetParityOf, matchedRecoveryReport } from './matched-recovery-report'

const scenarioOf = (report: Awaited<ReturnType<typeof matchedRecoveryReport>>, id: string) =>
  report.scenarios.find((entry) => entry.id === id)

function stringsOf(value: unknown): string[] {
  if (typeof value === 'string') {
    return [value]
  }
  if (Array.isArray(value)) {
    return value.flatMap(stringsOf)
  }
  if (value !== null && typeof value === 'object') {
    return Object.values(value).flatMap(stringsOf)
  }
  return []
}

describe('matched recovery fixture report', () => {
  it('rebuilds the same seeded report on repeated calls, digest included', async () => {
    const first = await matchedRecoveryReport()
    const second = await matchedRecoveryReport()
    expect(second).toEqual(first)
    const { digest, ...payload } = first
    expect(canonicalDigest('matched-recovery-report', payload)).toBe(digest)
    // CI publishes this build as the machine-readable fixture artifact (plugin-kit).
    const artifactPath = process.env.MATCHED_RECOVERY_REPORT
    if (artifactPath) {
      writeFileSync(
        artifactPath,
        `${JSON.stringify(
          {
            seed: first.seed,
            scope: first.provenance.scope,
            revision: process.env.GITHUB_SHA ?? 'unknown',
            digest: first.digest,
            provenance: first.provenance,
            report: first
          },
          null,
          2
        )}\n`
      )
    }
  })

  it('decides no-effect, recovery, cheaper-but-unsafe and underpowered cases apart', async () => {
    const report = await matchedRecoveryReport()
    expect(scenarioOf(report, 'no-effect')).toMatchObject({
      verdict: { outcome: 'rejected', coverage: { units: 100, completePairs: 100 } }
    })
    expect(scenarioOf(report, 'no-effect')?.verdict.reasonCodes).toContain('no_improvement')
    expect(scenarioOf(report, 'controlled-recovery')).toMatchObject({
      verdict: { outcome: 'eligible', coverage: { units: 20, completePairs: 20 } }
    })
    expect(scenarioOf(report, 'controlled-recovery')?.primaryEffect?.low).toBeGreaterThan(0)
    // Cheaper is not enough: the quality regression rejects it.
    expect(scenarioOf(report, 'cheaper-but-unsafe')?.verdict.outcome).toBe('rejected')
    expect(scenarioOf(report, 'cheaper-but-unsafe')?.verdict.reasonCodes).toContain('metric_worse')
    expect(scenarioOf(report, 'cheaper-but-unsafe')?.arms.candidate.costMicros).toBeLessThan(
      scenarioOf(report, 'cheaper-but-unsafe')?.arms.baseline.costMicros ?? 0
    )
    expect(scenarioOf(report, 'underpowered-inconclusive')?.verdict.outcome).toBe('inconclusive')
    expect(scenarioOf(report, 'underpowered-inconclusive')?.verdict.reasonCodes).toContain(
      'too_few_units'
    )
  })

  it('keeps declared budgets and charged costs inside the experiment budget in every scenario', async () => {
    const report = await matchedRecoveryReport()
    for (const scenario of report.scenarios) {
      expect(scenario.budget.parityAcrossArms).toBe(true)
      expect(scenario.budget.withinExperimentBudget).toBe(true)
      expect(scenario.arms.baseline.costQuality).toBe('reported')
      expect(scenario.arms.candidate.costQuality).toBe('reported')
      expect(
        (scenario.arms.baseline.costMicros ?? 0) + (scenario.arms.candidate.costMicros ?? 0)
      ).toBeLessThanOrEqual(scenario.budget.experimentCostMicros)
    }
  })

  it('never reads unknown spend as parity or as staying inside the budget', () => {
    const unknown = { costMicros: null, costQuality: 'unavailable' as const }
    const known = { costMicros: 100, costQuality: 'reported' as const }
    expect(budgetParityOf(unknown, known, 1_000)).toEqual({
      parityAcrossArms: false,
      withinExperimentBudget: false
    })
    expect(budgetParityOf(known, { ...known, costQuality: 'partial' as const }, 1_000)).toEqual({
      parityAcrossArms: false,
      withinExperimentBudget: false
    })
    expect(budgetParityOf(known, known, 150)).toEqual({
      parityAcrossArms: true,
      withinExperimentBudget: false
    })
    expect(budgetParityOf(known, known, 200)).toEqual({
      parityAcrossArms: true,
      withinExperimentBudget: true
    })
  })

  it('resets and restarts on the stored ledger without double charging', async () => {
    const report = await matchedRecoveryReport()
    expect(report.ledgerRestart).toMatchObject({
      restartVerdictMatches: true,
      resetAttemptChargedOnce: true,
      duplicateUsageChargedOnce: true,
      perTrialWithinCap: true,
      perArmWithinCap: true,
      experimentWithinCap: true
    })
  })

  it('isolates prepared per-arm repositories from foreign and hidden canaries', async () => {
    const report = await matchedRecoveryReport()
    expect(report.preparationIsolation).toMatchObject({
      sameAllowedBaseline: true,
      baselineContainsOwnCanary: true,
      candidateContainsOwnCanary: true,
      foreignCanariesAbsentBothDirections: true,
      hiddenCanaryAbsentBothArms: true,
      intentionalLeakRefused: true
    })
    expect(report.preparationIsolation.baseTreeDigest).toMatch(/^[0-9a-f]{40}$/)
    // Sanitized: no canary text, case content or prompt text reaches a report value.
    for (const value of stringsOf(report)) {
      expect(value).not.toContain('canary')
      expect(value).not.toContain('content-defect')
      expect(value).not.toContain('input-defect')
    }
  })

  it('labels every section synthetic and never measured', async () => {
    const report = await matchedRecoveryReport()
    expect(report.provenance).toEqual({
      nature: 'simulated',
      synthetic: true,
      scope: 'offline-fixture-report'
    })
    expect(report.repairAttribution.provenance).toEqual({ nature: 'simulated', synthetic: true })
    expect(report.ledgerRestart.provenance).toEqual({ nature: 'simulated', synthetic: true })
    expect(report.preparationIsolation.provenance).toEqual({
      inputs: 'synthetic',
      preparation: 'real-git'
    })
    for (const scenario of report.scenarios) {
      expect(scenario.verdict.reasonCodes).toContain('simulated_evidence')
    }
  })

  it('attributes the reset: helpful on a stall, harmful on productive work, missed when absent', async () => {
    const report = await matchedRecoveryReport()
    expect(report.repairAttribution.rows).toMatchObject([
      { armId: 'persistent', helpfulResets: 0, missedStalls: 1 },
      { armId: 'fresh', helpfulResets: 1, unnecessaryResets: 1, missedStalls: 0 },
      { armId: 'adaptive', helpfulResets: 0, missedStalls: 1 }
    ])
  })
})
