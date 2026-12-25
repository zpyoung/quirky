import { describe, expect, it } from 'vitest'
import { pairedMetricInterval } from '../evidence/metric-interval'
import {
  applyOrThrow,
  correctRepair,
  fixtureCases,
  fixtureDigest,
  freezeFixture,
  runFixture,
  scored,
  trialCost
} from './experiment-fixtures'
import type { ExperimentPlan, FrozenPlan } from './experiment-plan'
import { pairedEffects } from './paired-effects'
import { runtimeDrift } from './runtime-drift'
import { openTrialLedger, trialEvidence, type TrialLedger } from './trial-ledger'
import type { TrialResult } from './trial-result'
import { buildTrialSchedule, type PlannedTrial } from './trial-schedule'

const reportOf = (frozen: FrozenPlan, ledger: TrialLedger) =>
  pairedEffects(frozen, ledger, trialEvidence(frozen, ledger), 'candidate')
const report = (
  frozen: FrozenPlan,
  score: (trial: PlannedTrial) => Partial<TrialResult>,
  cost?: (trial: PlannedTrial) => number
) => reportOf(frozen, runFixture(frozen, score, cost))
const isCandidate = ({ armId }: PlannedTrial) => armId === 'candidate'
const effectOf = ({ metrics }: ReturnType<typeof pairedEffects>, id: string) => {
  const found = metrics.find(({ metricId }) => metricId === id)
  if (!found) {
    throw new Error(id)
  }
  return found
}
const metrics = (change: Partial<ExperimentPlan['metrics'][number]>): ExperimentPlan['metrics'] => [
  { definition: correctRepair, role: 'primary', caseKinds: null, failureValue: 0, ...change },
  { definition: trialCost, role: 'observed', caseKinds: null, failureValue: null }
]

describe('paired deltas', () => {
  it('keeps an unchanged pair as a zero delta that still allows an unseen loss', () => {
    const result = report(freezeFixture({ cases: fixtureCases(20) }), () => scored(1))
    expect(result.cases[0]).toMatchObject({ delta: { low: 0, high: 0 }, completeRepeats: 1 })
    const { delta, effect } = effectOf(result, 'verified-correct')
    expect(delta).toMatchObject({ estimate: 0, units: 20, exactUnits: 20 })
    expect(delta.low).toBeLessThan(-0.15)
    expect(effect.relation).toBe('uncertain')
  })

  it('scores a timeout as a failed repair and keeps its cost', () => {
    const frozen = freezeFixture({ cases: fixtureCases(1) })
    const result = report(
      frozen,
      (trial) =>
        isCandidate(trial)
          ? { status: 'timeout', failureReason: 'time_limit', measurements: {}, repairs: 2 }
          : scored(1),
      (trial) => (isCandidate(trial) ? 900 : 100)
    )
    expect(result.cases[0].delta).toEqual({ low: -1, high: -1 })
    expect(result.omitted).toEqual([])
    expect(result.totals.candidate).toMatchObject({
      costMicros: 900,
      costQuality: 'reported',
      repairs: 2
    })
  })

  it('lists each omitted pair with its reason and widens the interval', () => {
    const frozen = freezeFixture({ cases: fixtureCases(10) })
    const unreachable = {
      status: 'infrastructure-failed',
      failureReason: 'dependency_down'
    } as const
    const complete = report(frozen, (trial) => scored(isCandidate(trial) ? 1 : 0))
    const patchy = report(frozen, (trial) =>
      isCandidate(trial) && trial.caseId === 'defect-1'
        ? { ...unreachable, measurements: {} }
        : scored(isCandidate(trial) ? 1 : 0)
    )
    expect(patchy.omitted).toMatchObject([
      { caseId: 'defect-1', repeat: 1, reasons: [{ code: 'dependency_down' }] }
    ])
    expect(patchy.plannedPairs).toBe(10)
    expect(patchy.units).toBe(9)
    expect(effectOf(patchy, 'verified-correct').delta.units).toBe(10)
    expect(effectOf(patchy, 'verified-correct').delta.low).toBeLessThan(
      effectOf(complete, 'verified-correct').delta.low ?? 0
    )
    expect(patchy.totals.candidate.costMicros).toBe(1_000)
    expect(effectOf(patchy, 'cost').delta.high).toBeNull()
  })

  it('still counts a pair nobody delivered', () => {
    const frozen = freezeFixture({ cases: fixtureCases(2) })
    const ledger = runFixture(frozen, () => scored(1))
    const partial = pairedEffects(
      frozen,
      ledger,
      trialEvidence(frozen, ledger).filter(({ trial }) => trial.caseId !== 'defect-2'),
      'candidate'
    )
    expect(partial.plannedPairs).toBe(2)
    expect(partial.omitted).toMatchObject([
      { caseId: 'defect-2', reasons: [{ code: 'result_missing' }, { code: 'result_missing' }] }
    ])
    expect(partial.cases.find(({ caseId }) => caseId === 'defect-2')?.delta).toEqual({
      low: -1,
      high: 1
    })
    // the ledger still knows what the arm cost
    expect(partial.totals.candidate).toEqual({
      costMicros: 200,
      costQuality: 'reported',
      knownCostMicros: 200,
      elapsedMs: null,
      interventionMs: null,
      repairs: null
    })
  })

  it('counts no success that broke the shared allowance', () => {
    const frozen = freezeFixture({ cases: fixtureCases(3) })
    const result = report(
      frozen,
      (trial) => ({
        ...scored(1),
        repairs: isCandidate(trial) && trial.caseId === 'defect-1' ? 4 : 3
      }),
      (trial) => (isCandidate(trial) && trial.caseId === 'defect-2' ? 1_001 : 1_000)
    )
    expect(
      result.omitted.map(({ caseId, reasons }) => [caseId, reasons.map(({ code }) => code)]).sort()
    ).toEqual([
      ['defect-1', ['repairs_over_allowance']],
      ['defect-2', ['cost_over_allowance']]
    ])
  })

  it('counts issue families, not cases or repeats, and shows the spread between repeats', () => {
    const [first, second, third] = fixtureCases(3)
    const frozen = freezeFixture({
      cases: [first, { ...second, familyId: first.familyId }, third],
      repetitions: 2
    })
    const result = report(frozen, (trial) => scored(isCandidate(trial) ? trial.repeat - 1 : 0))
    expect(result.units).toBe(2)
    const { delta, repeatSpread } = effectOf(result, 'verified-correct')
    expect(delta).toMatchObject({ units: 2, estimate: 0.5 })
    expect(repeatSpread).toBeCloseTo(Math.SQRT1_2)
  })

  it('takes the covered cases from the plan and reports an unmeasured score as missing', () => {
    const clean = fixtureCases(1, { kind: 'clean-control' })
    const frozen = freezeFixture({
      cases: [...fixtureCases(2), ...clean],
      metrics: [
        ...metrics({ caseKinds: ['defect'] }),
        {
          definition: { ...correctRepair, id: 'left-alone' },
          role: 'guardrail',
          caseKinds: ['clean-control'],
          failureValue: 0
        }
      ]
    })
    const result = report(frozen, ({ caseId }) =>
      caseId === 'defect-2'
        ? scored(1)
        : { measurements: { 'left-alone': { value: 1, quality: 'reported' } } }
    )
    expect(result.unitsByKind).toEqual({ defect: 1, 'clean-control': 1 })
    expect(result.omitted).toMatchObject([
      {
        caseId: 'defect-1',
        reasons: [{ code: 'metric_unmeasured' }, { code: 'metric_unmeasured' }]
      }
    ])
  })

  it('never reads a missing cost as zero, but still shows what was spent', () => {
    const frozen = freezeFixture({ cases: fixtureCases(1) })
    const unmeasured = runFixture(
      frozen,
      () => scored(1),
      (trial) => (isCandidate(trial) ? null : 100)
    )
    expect(reportOf(frozen, unmeasured).totals.candidate).toMatchObject({
      costMicros: null,
      costQuality: 'unavailable',
      knownCostMicros: 0
    })
    const { totals, cases } = reportOf(
      frozen,
      applyOrThrow(frozen, unmeasured, {
        type: 'usage',
        operationId: buildTrialSchedule(frozen).find(isCandidate)?.operationId ?? '',
        cumulativeMicros: 70,
        quality: 'partial',
        final: true,
        activeMs: 50,
        now: 3
      })
    )
    expect(totals.candidate).toMatchObject({
      costMicros: null,
      costQuality: 'partial',
      knownCostMicros: 70
    })
    expect(cases.find(({ metricId }) => metricId === 'cost')?.delta).toEqual({
      low: -30,
      high: null
    })
  })

  it('charges nothing to an arm whose trials were never sent', () => {
    const frozen = freezeFixture({ cases: fixtureCases(1) })
    expect(reportOf(frozen, openTrialLedger(frozen)).totals.candidate).toMatchObject({
      costMicros: 0,
      costQuality: 'reported',
      knownCostMicros: 0
    })
  })
})

describe('error rate without a real difference', () => {
  const tail = 0.025
  const runs = 1_000
  /** Seeded draws between 0 and 1, so every run of the test sees the same experiments. */
  const draws = (): (() => number) => {
    let state = 7
    return () => {
      state = (state * 48_271) % 2_147_483_647
      return state / 2_147_483_647
    }
  }
  const shareOf = (isMistake: () => boolean): number =>
    Array.from({ length: runs }, isMistake).filter(Boolean).length / runs

  it.each([20, 60])('stays within the allowed share for %i families', (families) => {
    const falseWins = (hideLosses: boolean): number => {
      const draw = draws()
      const passes = (): number => (draw() < 0.5 ? 1 : 0)
      return shareOf(() => {
        const units = Array.from({ length: families }, () => {
          const delta = passes() - passes()
          return hideLosses && delta < 0 ? { low: null, high: null } : { low: delta, high: delta }
        })
        return (pairedMetricInterval(correctRepair, units, tail).low ?? -1) > 0
      })
    }
    expect(falseWins(false)).toBeLessThanOrEqual(tail)
    // an arm whose losses go missing gains nothing by it
    expect(falseWins(true)).toBeLessThanOrEqual(tail)
  })

  it.each([8, 20, 60])('sees no saving in rare runaway trials over %i families', (families) => {
    const draw = draws()
    // 19 trials save 50 and the twentieth costs 950 more, so nothing is saved on average
    const falseSavings = shareOf(() => {
      const units = Array.from({ length: families }, () => {
        const delta = draw() < 0.05 ? 950 : -50
        return { low: delta, high: delta }
      })
      return (pairedMetricInterval(trialCost, units, tail, { min: 0, max: 1_000 }).high ?? 0) < 0
    })
    expect(falseSavings).toBeLessThanOrEqual(tail)
  })

  it('still finds a halved cost in uneven trials when the cap is four times the usual cost', () => {
    const draw = draws()
    // from nothing to twice the usual cost, so one arm often looks dearer on a single case
    const cost = (usual: number): number => 2 * usual * draw()
    const found = shareOf(() => {
      const units = Array.from({ length: 60 }, () => {
        const delta = cost(125) - cost(250)
        return { low: delta, high: delta }
      })
      return (pairedMetricInterval(trialCost, units, tail, { min: 0, max: 1_000 }).high ?? 0) < 0
    })
    expect(found).toBeGreaterThan(0.9)
  })
})

describe('runtime drift', () => {
  it('names drifted and unrecorded trials, and leaves their pairs out', () => {
    const frozen = freezeFixture({
      cases: fixtureCases(10),
      minimumEvidence: { units: 1, unitsByKind: {}, maximumOmittedShare: 0.1 }
    })
    const { environment } = frozen.plan.basis
    const drift = (cases: string[], providers: string | null) =>
      runFixture(frozen, (trial) => ({
        ...scored(1),
        ...(isCandidate(trial) && cases.includes(trial.caseId)
          ? { runtime: { environment, providers } }
          : {})
      }))
    const one = drift(['defect-1'], null)
    expect(runtimeDrift(frozen, trialEvidence(frozen, one))).toMatchObject({
      reasons: [{ code: 'providers_unrecorded' }],
      isMaterial: false
    })
    expect(reportOf(frozen, one).omitted).toHaveLength(1)
    const both = drift(['defect-1', 'defect-2'], fixtureDigest('update'))
    const two = runtimeDrift(frozen, trialEvidence(frozen, both))
    expect(two).toMatchObject({ reasons: [{ code: 'providers_drifted' }, {}], isMaterial: true })
    expect(two.trials).toHaveLength(2)
  })
})
