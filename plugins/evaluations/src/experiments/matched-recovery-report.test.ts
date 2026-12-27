import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { matchedRecoveryReport } from './matched-recovery-report'

const fixture = JSON.parse(
  readFileSync(new URL('./matched-recovery.fixture.json', import.meta.url), 'utf8')
) as ReturnType<typeof matchedRecoveryReport>

const scenarioOf = (id: string) => fixture.scenarios.find((entry) => entry.id === id)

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
  it('rebuilds the committed machine-readable fixture exactly, on repeated calls', () => {
    expect(matchedRecoveryReport()).toEqual(fixture)
    expect(matchedRecoveryReport()).toEqual(fixture)
    expect(matchedRecoveryReport().digest).toBe(fixture.digest)
  })

  it('decides no-effect, recovery, cheaper-but-unsafe and underpowered cases apart', () => {
    expect(scenarioOf('no-effect')).toMatchObject({
      verdict: { outcome: 'rejected', coverage: { units: 100, completePairs: 100 } }
    })
    expect(scenarioOf('no-effect')?.verdict.reasonCodes).toContain('no_improvement')
    expect(scenarioOf('controlled-recovery')).toMatchObject({
      verdict: { outcome: 'eligible', coverage: { units: 20, completePairs: 20 } }
    })
    expect(scenarioOf('controlled-recovery')?.primaryEffect?.low).toBeGreaterThan(0)
    // Cheaper is not enough: the quality regression rejects it.
    expect(scenarioOf('cheaper-but-unsafe')?.verdict.outcome).toBe('rejected')
    expect(scenarioOf('cheaper-but-unsafe')?.verdict.reasonCodes).toContain('metric_worse')
    expect(scenarioOf('cheaper-but-unsafe')?.arms.candidate.costMicros).toBeLessThan(
      scenarioOf('cheaper-but-unsafe')?.arms.baseline.costMicros ?? 0
    )
    expect(scenarioOf('underpowered-inconclusive')?.verdict.outcome).toBe('inconclusive')
    expect(scenarioOf('underpowered-inconclusive')?.verdict.reasonCodes).toContain('too_few_units')
  })

  it('keeps declared budgets and charged costs inside the experiment budget in every scenario', () => {
    for (const scenario of fixture.scenarios) {
      expect(scenario.budget.parityAcrossArms).toBe(true)
      expect(scenario.budget.withinExperimentBudget).toBe(true)
      expect(scenario.arms.baseline.costQuality).toBe('reported')
      expect(scenario.arms.candidate.costQuality).toBe('reported')
      expect(
        (scenario.arms.baseline.costMicros ?? 0) + (scenario.arms.candidate.costMicros ?? 0)
      ).toBeLessThanOrEqual(scenario.budget.experimentCostMicros)
    }
  })

  it('replays every scenario ledger to the same verdict digest', () => {
    for (const scenario of fixture.scenarios) {
      expect(scenario.verdict.replayMatches).toBe(true)
      expect(scenario.verdict.replayVerdictDigest).toBe(scenario.verdict.verdictDigest)
    }
  })

  it('isolates participant inputs from hidden evaluator material in both directions', () => {
    for (const scenario of fixture.scenarios) {
      expect(scenario.isolation).toEqual({
        sharedInputsAcrossArms: true,
        hiddenMarkersAbsentFromOtherArmInputs: true,
        participantInputDiffersFromCaseContent: true
      })
    }
    // Sanitized: no seed preimage, case content or prompt text reaches a report value.
    for (const value of stringsOf(fixture)) {
      expect(value).not.toContain('matched-recovery-hidden')
      expect(value).not.toContain('content-defect')
      expect(value).not.toContain('input-defect')
    }
  })

  it('attributes the reset: helpful on a stall, harmful on productive work, missed when absent', () => {
    expect(fixture.repairAttribution.rows).toMatchObject([
      { armId: 'persistent', helpfulResets: 0, missedStalls: 1 },
      { armId: 'fresh', helpfulResets: 1, unnecessaryResets: 1, missedStalls: 0 },
      { armId: 'adaptive', helpfulResets: 0, missedStalls: 1 }
    ])
  })
})
