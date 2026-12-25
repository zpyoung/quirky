import { resolveHandoffPolicy } from '@quirky/plugin-sdk/handoff'
import {
  consultReferee,
  decideReferee,
  REFEREE_DEFAULT_POLICY,
  refereeInterventions,
  type ProgressInput,
  type RefereeRecord
} from '@quirky/plugin-sdk/referee'
import { describe, expect, it } from 'vitest'
import type { EvaluationVerdict } from '../evidence/evaluation-verdict'
import { readableRecords } from '../records/readable-records.fixture'
import { EvaluationsDb } from '../store/evaluations-db'
import {
  fixtureArm,
  fixtureCases,
  fixtureDigest,
  freezeFixture,
  runFixture,
  scored
} from './experiment-fixtures'
import type { RepairStrategy } from './experiment-plan'
import { openRun } from './experiment-run'
import { advanceExperiment, openExperiment } from './experiment-runner'
import { decideExperiment } from './experiment-verdict'
import {
  parallelExplorationValue,
  recommendStrategies,
  repairStrategyReport,
  type RepairLabels,
  type RepairTrial
} from './repair-report'
import { ScriptedTrials } from './scripted-trials.fixture'
import { trialEvidence } from './trial-ledger'
import { trialLedgerSchema } from './trial-ledger-schema'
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

const STEPS = 6
/** One case where the worker repeats itself until its session ends, and one that takes four steps in a row. */
type Work = 'stuck' | 'long'
type Repair = {
  isSolved: boolean
  resetSteps: number[]
  failedChecks: number
  records: RefereeRecord[]
}

/** A scripted worker under the SDK's own referee and handoff rules, as an engine would call them. */
async function repair(
  strategy: RepairStrategy,
  work: Work,
  isRefereeDown: boolean
): Promise<Repair> {
  const attempts: ProgressInput['attempts'] = []
  const records: RefereeRecord[] = []
  const resetSteps: number[] = []
  let sinceReset = 0
  for (let step = 1; step <= STEPS; step += 1) {
    sinceReset += 1
    if (work === 'stuck' ? resetSteps.length > 0 : sinceReset === 4) {
      return { isSolved: true, resetSteps, failedChecks: step - 1, records }
    }
    attempts.push({
      attempt: `step-${step}`,
      input: `tree-${step}`,
      changed: true,
      approach: work,
      progress: work === 'stuck' ? 'none' : 'gain',
      failure: fixtureDigest(work === 'stuck' ? 'same' : `step-${step}`),
      checks: { passed: 0, total: 1 },
      checkpoint: null
    })
    const input: ProgressInput = {
      version: 1,
      at: step,
      subject: 'case',
      objective: 'pass',
      attempts,
      approaches: null,
      interventions: refereeInterventions(records),
      restorable: null,
      waiting: null,
      remaining: null,
      elapsedMs: null,
      allowance: {
        attempts: { limit: STEPS + 1, spent: step },
        activeMs: { limit: null, spent: null },
        costUsd: { limit: null, spent: null }
      }
    }
    if (strategy === 'adaptive') {
      const consultation = await consultReferee({
        input,
        provider: isRefereeDown ? () => Promise.reject(new Error('offline')) : null,
        bounds: { timeMs: 1000, costUsd: 1 }
      })
      records.push(
        decideReferee({
          consultation,
          input,
          policy: { ...REFEREE_DEFAULT_POLICY, mode: 'experiment' },
          host: { now: step, owned: true, supported: ['continue', 'reset'], holds: [] }
        })
      )
    }
    const isAdvisedToReset = records.at(-1)?.effective?.action === 'reset'
    const next = resolveHandoffPolicy({
      requested: ({ persistent: 'continue', fresh: 'handoff', adaptive: 'adaptive' } as const)[
        strategy
      ],
      session: 'eligible',
      host: {
        freshSession: true,
        continueSession: true,
        workspace: 'disposable',
        memory: 'excluded'
      },
      rule: { policy: 'continue', reason: 'default' },
      recommendation: isAdvisedToReset ? { policy: 'handoff', reason: 'referee' } : null
    })
    if (next.status === 'ready' && next.isolation.session === 'fresh') {
      resetSteps.push(step)
      sinceReset = 0
    }
  }
  return { isSolved: false, resetSteps, failedChecks: STEPS, records }
}

it('compares all three strategies in a stored experiment, and counts a failed referee call against nobody', async () => {
  const { plan: base } = repairPlan(3)
  const plan = {
    ...base,
    basis: { ...base.basis, resourceLimits: null },
    nature: 'simulated' as const,
    minimumEvidence: { units: 1, unitsByKind: {}, maximumOmittedShare: 1 },
    maximumRepairs: STEPS
  }
  const planned = buildTrialSchedule(freezeFixture(plan))
  const workOf = (caseId: string): Work => (caseId === 'stalled-2' ? 'long' : 'stuck')
  const isRefereeDown = (caseId: string) => caseId === 'stalled-3'
  const repairs = new Map(
    await Promise.all(
      planned.map(async ({ armId, caseId }) => {
        const strategy = strategies.find((name) => name === armId) ?? 'persistent'
        const made = await repair(strategy, workOf(caseId), isRefereeDown(caseId))
        return [`${armId} ${caseId}`, made] as const
      })
    )
  )
  const madeBy = (armId: string, caseId: string) => repairs.get(`${armId} ${caseId}`)
  expect(madeBy('adaptive', 'stalled-3')?.records.map(({ veto }) => veto?.reason)).toEqual(
    Array.from({ length: STEPS }, () => 'provider_unavailable')
  )

  const db = new EvaluationsDb(null)
  const records = readableRecords(db)
  const opened = openExperiment(
    records,
    { nature: 'simulated', enforcesLimits: true },
    { projectKey: 'folder:/work', operationId: 'repair', draft: plan },
    1
  )
  const run = opened.ok ? openRun(records, opened.key)?.run : null
  if (!run) {
    throw new Error('experiment_not_opened')
  }
  const workers = new ScriptedTrials(run.frozen)
  workers.scriptOf = ({ armId, caseId }) => {
    const made = madeBy(armId, caseId)
    const isCostKnown = made?.records.every(({ cost }) => cost.usd !== null) ?? false
    return {
      costMicros: isCostKnown ? 100 : null,
      isUsageFinal: true,
      result: { ...scored(made?.isSolved ? 1 : 0), repairs: made?.failedChecks ?? null }
    }
  }
  const ports = {
    launcher: workers,
    scorer: workers,
    evaluator: { kind: 'plugin', id: 'evaluator' }
  } as const
  for (let step = 0; step < 100; step += 1) {
    workers.now += 15_000
    if (
      (await advanceExperiment(records, ports, run.key, {
        now: () => workers.now,
        deadline: Infinity
      })) === 'closed'
    ) {
      break
    }
  }
  const stored = trialEvidence(run.frozen, trialLedgerSchema.parse(records.state(run.key)?.state))
  db.close()

  const results = stored.map(({ trial: { operationId, armId, caseId }, result }) => {
    const made = madeBy(armId, caseId)
    return {
      operationId,
      failedChecks: made?.failedChecks ?? 0,
      resetSteps: made?.resetSteps ?? [],
      verifiedCorrect:
        result?.status === 'completed' ? result.measurements['verified-correct'].value === 1 : null
    }
  })
  const labels = stored.flatMap(({ trial: { operationId, caseId } }) =>
    Array.from({ length: STEPS }, (_, index) => ({
      operationId,
      step: index + 1,
      // The same failure three times running is a stall.
      stalled: workOf(caseId) === 'stuck' && index >= 2
    }))
  )
  const report = repairStrategyReport(run.frozen, results, { stalls: labels, approaches: [] })
  const rowFor = (name: string) => report.find(({ armId }) => armId === name)
  expect(rowFor('persistent')).toMatchObject({ helpfulResets: 0, unnecessaryResets: 0 })
  expect(rowFor('fresh')?.unnecessaryResets).toBeGreaterThan(0)
  // Reset once on the case it was stuck on, and never on the one that made progress.
  expect(rowFor('adaptive')).toMatchObject({ helpfulResets: 1, unnecessaryResets: 0 })
  // Without advice it went on in its own session, so the stall was missed, and that is recorded.
  expect(madeBy('adaptive', 'stalled-3')).toMatchObject({ isSolved: false, resetSteps: [] })
  expect(rowFor('adaptive')?.missedStalls).toBeGreaterThan(0)
  const failedCall = stored.find(
    ({ trial }) => trial.armId === 'adaptive' && trial.caseId === 'stalled-3'
  )
  expect(failedCall?.usage?.costMicros).toBeNull()
})
