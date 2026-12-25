import { describe, expect, it } from 'vitest'
import type { EvaluationVerdict } from '../evidence/evaluation-verdict'
import {
  fixtureArm,
  fixtureCases,
  fixtureDigest,
  freezeFixture,
  runFixture,
  scored
} from './experiment-fixtures'
import type { RepairStrategy } from './experiment-plan'
import { decideExperiment } from './experiment-verdict'
import {
  parallelExplorationValue,
  recommendStrategies,
  repairStrategyReport,
  type RepairLabels,
  type RepairTrial
} from './repair-report'
import { buildTrialSchedule } from './trial-schedule'

const strategies: RepairStrategy[] = ['persistent', 'fresh', 'adaptive']
const arm = (strategy: RepairStrategy) =>
  fixtureArm(strategy, {
    strategy,
    candidate: {
      id: strategy,
      configuration: {
        definition: { id: 'shared', revision: 1, digest: fixtureDigest('shared') },
        contextPolicy: { id: strategy, revision: 1, digest: fixtureDigest(strategy) }
      },
      parentDigest: fixtureDigest('parent'),
      capabilities: []
    }
  })
const repairPlan = (count: number) =>
  freezeFixture({
    baseline: arm('persistent'),
    candidates: [arm('fresh'), arm('adaptive')],
    cases: fixtureCases(count, { kind: 'stalled' }),
    nature: 'measured',
    minimumEvidence: { units: 10, unitsByKind: {}, maximumOmittedShare: 0 }
  })

const frozen = repairPlan(2)
const idOf = (armId: string, caseNumber: number): string => {
  const found = buildTrialSchedule(frozen).find(
    (trial) => trial.armId === armId && trial.caseId === `stalled-${caseNumber}`
  )
  return found?.operationId ?? ''
}
const trial = (
  armId: string,
  caseNumber: number,
  verifiedCorrect: boolean | null,
  resetSteps: number[] = []
): RepairTrial => ({
  operationId: idOf(armId, caseNumber),
  failedChecks: 1,
  resetSteps,
  verifiedCorrect
})
/** The first case stalls and the second is a long but productive rewrite. */
const stalls: RepairLabels['stalls'] = strategies.flatMap((armId) => [
  { operationId: idOf(armId, 1), step: 1, stalled: true },
  { operationId: idOf(armId, 2), step: 1, stalled: false }
])
const approach = (armId: string, caseNumber: number, name: string, change = {}) => ({
  operationId: idOf(armId, caseNumber),
  rubricDigest: frozen.plan.basis.scoring.digest,
  blinded: true,
  approach: name,
  ...change
})
const rowOf = (trials: RepairTrial[], labels: RepairLabels, armId: string) =>
  repairStrategyReport(frozen, trials, labels).find((row) => row.armId === armId)

const trials = [
  trial('persistent', 1, false),
  trial('persistent', 2, true),
  trial('fresh', 1, true, [1]),
  trial('fresh', 2, false, [1]),
  trial('adaptive', 1, false),
  trial('adaptive', 2, false)
]

describe('resets', () => {
  it('tells helpful and unnecessary resets from missed stalls', () => {
    const labels = { stalls, approaches: [] }
    expect(rowOf(trials, labels, 'fresh')).toMatchObject({
      unnecessaryResets: 1,
      helpfulResets: 1,
      missedStalls: 0,
      unknown: 0
    })
    expect(rowOf(trials, labels, 'adaptive')).toMatchObject({
      unnecessaryResets: 0,
      helpfulResets: 0,
      missedStalls: 1
    })
  })

  it('gives no credit without a label or a known result on the persistent arm', () => {
    const unlabelled = rowOf(trials, { stalls: [], approaches: [] }, 'fresh')
    expect(unlabelled).toMatchObject({ unnecessaryResets: 0, helpfulResets: 0, unknown: 2 })
    const [, ...withoutPersistent] = trials
    expect(rowOf(withoutPersistent, { stalls, approaches: [] }, 'fresh')).toMatchObject({
      helpfulResets: 0,
      unknown: 1
    })
  })

  it('judges nothing from a reset at no known step or from two reports of one trial', () => {
    const labels = { stalls, approaches: [] }
    const none = { unnecessaryResets: 0, helpfulResets: 0, missedStalls: 0, unknown: 1 }
    expect(rowOf([trial('fresh', 2, true, [2])], labels, 'fresh')).toMatchObject({
      ...none,
      unknown: 2
    })
    const twice = [...trials, trial('fresh', 1, false, [])]
    expect(rowOf(twice, labels, 'fresh')).toMatchObject({ ...none, unnecessaryResets: 1 })
  })
})

describe('parallel exploration', () => {
  const rateAll = (freshName: string, change = {}) => ({
    stalls,
    approaches: strategies.flatMap((armId) => [
      approach(armId, 1, armId === 'fresh' ? freshName : 'patch', change),
      approach(armId, 2, 'patch', change)
    ])
  })
  const value = (entries: RepairTrial[], labels: RepairLabels) =>
    parallelExplorationValue(repairStrategyReport(frozen, entries, labels)).worthInvestigating

  it('is worth a look when strategies solve different cases in different ways', () => {
    expect(value(trials, rateAll('rewrite'))).toBe(true)
    const same = trials.map((entry) => ({ ...entry, verifiedCorrect: true }))
    expect(value(same, rateAll('patch'))).toBe(false)
  })

  it('compares approaches between strategies on the same case, not within one strategy', () => {
    const rate = (nameOf: (armId: string, caseNumber: number) => string) => ({
      stalls,
      approaches: strategies.flatMap((armId) =>
        [1, 2].map((caseNumber) => approach(armId, caseNumber, nameOf(armId, caseNumber)))
      )
    })
    const byCase = rate((_, caseNumber) => (caseNumber === 1 ? 'rewrite' : 'patch'))
    expect(value(trials, byCase)).toBe(false)
    const byStrategy = rate((armId) => (armId === 'fresh' ? 'rewrite' : 'patch'))
    expect(value(trials, byStrategy)).toBe(true)
  })

  it('takes a lucky repeat of one case for no sign of different strengths', () => {
    const repeated = freezeFixture({
      ...frozen.plan,
      cases: [frozen.plan.cases[0]],
      repetitions: 2
    })
    const lucky = buildTrialSchedule(repeated).map(({ operationId, armId, repeat }) => ({
      operationId,
      failedChecks: 0,
      resetSteps: [],
      verifiedCorrect: armId === (repeat === 1 ? 'fresh' : 'persistent')
    }))
    const report = repairStrategyReport(repeated, lucky, { stalls: [], approaches: [] })
    expect(report.map(({ solvedAlone }) => solvedAlone)).toEqual([0, 0, 0])
  })

  it('stays open without blinded ratings under the frozen rubric', () => {
    expect(value(trials, { stalls, approaches: [] })).toBeNull()
    expect(value(trials, rateAll('rewrite', { blinded: false }))).toBeNull()
    expect(value(trials, rateAll('rewrite', { rubricDigest: fixtureDigest('later') }))).toBeNull()
  })
})

describe('recommendation', () => {
  const decided = (count: number) => {
    const plan = repairPlan(count)
    const ledger = runFixture(plan, ({ armId }) => scored(armId === 'fresh' ? 1 : 0.5))
    const evaluator = { kind: 'plugin', id: 'evaluator' } as const
    return { plan, verdicts: decideExperiment({ frozen: plan, ledger, evaluator, decidedAt: 9 }) }
  }
  const large = decided(100)
  const advise = (
    { plan, verdicts }: typeof large,
    change: Partial<EvaluationVerdict> = {}
  ): string[] =>
    recommendStrategies(
      plan,
      verdicts.map((verdict) => ({ ...verdict, ...change }))
    ).map(({ armId, recommendation }) => `${armId}:${recommendation}`)

  it('recommends a trial, a rejection or neither, and always keeps the default', () => {
    expect(advise(large)).toEqual(['persistent:retain', 'fresh:trial', 'adaptive:reject'])
    expect(advise(decided(3))).toEqual(['persistent:retain', 'fresh:null', 'adaptive:null'])
  })

  it('recommends nothing from simulated evidence or another plan', () => {
    expect(advise(large, { nature: 'simulated' }).slice(1)).toEqual(['fresh:null', 'adaptive:null'])
    expect(advise(large, { planDigest: fixtureDigest('other') }).slice(1)).toEqual([
      'fresh:null',
      'adaptive:null'
    ])
  })
})
