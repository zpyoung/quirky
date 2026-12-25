import { afterEach, beforeEach, expect, it } from 'vitest'
import type { EvaluationVerdict } from '../evidence/evaluation-verdict'
import {
  correctRepair,
  fixtureArm,
  fixtureCases,
  freezeFixture,
  runFixture,
  scored,
  trialCost
} from '../experiments/experiment-fixtures'
import type { ExperimentPlan } from '../experiments/experiment-plan'
import { decideExperiment } from '../experiments/experiment-verdict'
import type { EvaluationRecords } from '../records/evaluation-records'
import { readableRecords } from '../records/readable-records.fixture'
import { EvaluationsDb } from '../store/evaluations-db'
import { frontierRulesFrom, publishSettled } from './frontier-publishing'
import { FRONTIER, loadFrontier } from './frontier-store'

const PROJECT = 'folder:/work'

let db: EvaluationsDb
let records: EvaluationRecords

beforeEach(() => {
  db = new EvaluationsDb(null)
  records = readableRecords(db)
})
afterEach(() => db.close())

function settle(experimentId: string, change: Partial<ExperimentPlan> = {}) {
  const frozen = freezeFixture({ experimentId, cases: fixtureCases(20), ...change })
  const ledger = runFixture(frozen, ({ armId }) => scored(armId === 'candidate' ? 1 : 0))
  const [verdict] = decideExperiment({
    frozen,
    ledger,
    evaluator: { kind: 'plugin', id: 'evaluator' },
    decidedAt: 10
  })
  return { plan: frozen.plan, verdict }
}

function publish(
  { plan, verdict }: { plan: ExperimentPlan; verdict: EvaluationVerdict },
  approvedAt = 1,
  now = 20
) {
  const rules = frontierRulesFrom(plan, approvedAt)
  const published = publishSettled(records, PROJECT, verdict, rules, now)
  if (!published.ok) {
    throw new Error(published.reasons.map(({ code }) => code).join())
  }
  return published
}
const loaded = (key: ReturnType<typeof publish>['key']) => {
  const frontier = loadFrontier(records, key)
  if (frontier === null) {
    throw new Error('frontier_missing')
  }
  return frontier.record
}
const withTolerance = (tolerance: number): Pick<ExperimentPlan, 'metrics'> => ({
  metrics: [
    {
      definition: { ...correctRepair, tolerance },
      role: 'primary',
      caseKinds: null,
      failureValue: 0
    },
    { definition: trialCost, role: 'observed', caseKinds: null, failureValue: null }
  ]
})

it('collects experiments with the same rules in one frontier, and a repeat changes nothing', () => {
  const first = publish(settle('experiment-1'), 5)
  expect(publish(settle('experiment-1'), 5, 30)).toEqual(first)

  // Approved earlier and settled later: the rules are as old as their first approval.
  const second = publish(settle('experiment-2'), 3, 40)
  expect(second.key).toEqual(first.key)
  const { entries, rules } = loaded(first.key)
  expect(rules.fixedAt).toBe(3)
  expect(new Set(entries.map(({ evidenceDigest }) => evidenceDigest)).size).toBe(2)
})

it('starts another frontier when a tolerance or a floor changes, and keeps the first', () => {
  const first = publish(settle('experiment-1'))
  const before = loaded(first.key)
  const others = [
    withTolerance(0.1),
    {
      metrics: [{ ...withTolerance(0.05).metrics[0], definition: { ...correctRepair, limit: 0.9 } }]
    }
  ].map((change, index) => publish(settle(`other-${index}`, change)))
  expect(new Set([first, ...others].map(({ key }) => key.stateId)).size).toBe(3)
  expect(loaded(first.key)).toEqual(before)
})

it('never mixes recorded results with those that Quirky launched', () => {
  const launched = publish(settle('experiment-1'))
  const recorded = publish(settle('experiment-2', { origin: 'recorded' }))
  expect(records.openStates(PROJECT, FRONTIER)).toHaveLength(2)
  expect([launched, recorded].map(({ key }) => loaded(key).rules.origin)).toEqual([
    'launched',
    'recorded'
  ])

  // Not even when somebody passes the rules of the other.
  const candidates = [fixtureArm('another')]
  const mixed = settle('experiment-3', { origin: 'recorded', candidates })
  const { plan } = settle('experiment-1')
  publishSettled(records, PROJECT, mixed.verdict, frontierRulesFrom(plan, 1), 50)
  const row = loaded(launched.key).rows.find(
    ({ configurationDigest }) => configurationDigest === mixed.verdict.candidate.configurationDigest
  )
  expect(row).toMatchObject({
    standing: 'not-comparable',
    reasons: [{ code: 'basis_mismatch', subject: 'origin' }]
  })
})
