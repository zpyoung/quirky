import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  addedFunctionRecord,
  behaviorPlan,
  behaviorSettings
} from '../contracts/behavior-comparison-fixture'
import { smallCase } from '../contracts/dataset-fixture'
import {
  comparisonPlan,
  openComparisonFixture,
  recorded,
  recording,
  reviewerArm
} from '../contracts/reviewer-comparison-fixture'
import { contentDigest } from '../dataset/evaluation-case'
import { sampleComparison } from '../seeds/sample-comparison'
import { withoutWorkEvidence } from '../store/earlier-database.fixture'
import { EvaluationsDb } from '../store/evaluations-db'
import type { BehaviorPlan } from './behavior-plan'
import { armSubject, parseReviewPlan, planDigest, type ReviewPlan } from './review-plan'
import { ReviewStore } from './review-store'

const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()))

async function open(...input: Parameters<typeof openComparisonFixture>) {
  const fixture = await openComparisonFixture(...input)
  cleanups.push(() => fixture.db.close())
  return fixture
}

const SUM = smallCase('sum', 'defect', 3)
const LIST = smallCase('list', 'defect', 5)

/** Approved plans and shortlists are known by these, so a new optional field must not move them. */
it('keeps the digests of plans and reviewers from before behaviour records', () => {
  expect(planDigest(sampleComparison)).toBe(
    'ad517e34ea9d1bcfcaee6ea35c76a224fa9fea95a50cca8ad2305191c23f0892'
  )
  expect(sampleComparison.arms.map((arm) => armSubject(arm))).toEqual([
    'general@9eff0f096bcea7ae',
    'async@a52852e8e7cd29ba'
  ])
})

const plan = behaviorPlan([SUM])
const [plain = reviewerArm('a', ''), informed = reviewerArm('b', '')] = plan.arms
const settings = behaviorSettings([SUM])
const withRecords = (records: object) => ({
  ...plan,
  behavior: { ...settings, records: { ...settings.records, ...records } }
})
const [entry] = settings.records.entries
const record = addedFunctionRecord(SUM)
const [change] = record.changes
const { behavior: _behavior, ...withoutSettings } = plan
const started: Partial<ReviewPlan> = {
  runner: { kind: 'sessions' },
  budget: { ...plan.budget, maxSpend: { currency: 'USD', micros: '1000000' } }
}
const startedFor = (cohort: BehaviorPlan['cohort']) => ({
  ...plan,
  ...started,
  behavior: { ...settings, cohort }
})
const SECOND_ONLY = 'only the second gets the records'

it.each<[string, unknown, string]>([
  ['a single reviewer', { ...plan, arms: [informed], change: null }, SECOND_ONLY],
  ['a third reviewer', { ...plan, arms: [plain, informed, { ...plain, id: 'c' }] }, SECOND_ONLY],
  ['records for the first', { ...plan, arms: [informed, plain] }, SECOND_ONLY],
  ['records for both', { ...plan, arms: [{ ...informed, id: 'a' }, informed] }, SECOND_ONLY],
  ['records without what fixes them', withoutSettings, SECOND_ONLY],
  ['settings that no reviewer uses', { ...comparisonPlan(), behavior: settings }, SECOND_ONLY],
  [
    'reviewers that also differ in effort',
    { ...plan, arms: [plain, { ...informed, effort: 'low' }] },
    'arms_not_matched: b: effort, evidence'
  ],
  [
    'two records for one case',
    withRecords({ entries: [entry, entry] }),
    'one record for each case'
  ],
  [
    'a record that another version made',
    withRecords({ entries: [{ ...entry, answer: { ...record, comparer: 'behavior-diff@1' } }] }),
    'the one that made every record'
  ],
  [
    'a record with a field nobody checks',
    withRecords({ entries: [{ ...entry, answer: { ...record, summary: 'It is wrong.' } }] }),
    'Unrecognized key: "summary"'
  ],
  [
    'prose in the name of a record',
    withRecords({
      entries: [
        {
          ...entry,
          answer: {
            ...record,
            changes: [{ ...change, capability: { ...change?.capability, symbol: 'It is wrong.' } }]
          }
        }
      ]
    }),
    'capability.symbol'
  ],
  ['people as a started agent', startedFor('people'), 'when agents are started'],
  ['a script as a started agent', startedFor('scripted'), 'when agents are started'],
  [
    'fewer families than a claim needs',
    {
      ...plan,
      behavior: { ...settings, promotion: { ...settings.promotion, minFamilies: 2 } }
    },
    'promotion.minFamilies'
  ]
])('refuses %s', (_name, raw, problem) => {
  expect(() => parseReviewPlan(raw)).toThrow(problem)
})

it('accepts agents, and a plan whose records are kept elsewhere', () => {
  expect(parseReviewPlan(startedFor('agents')).behavior?.cohort).toBe('agents')
  expect(parseReviewPlan(withRecords({ entries: [] })).behavior?.records.entries).toEqual([])
})

it('keeps records apart from their plan and unreadable, and erases one with its case', async () => {
  const fixture = await open([
    [SUM, 'development'],
    [LIST, 'development']
  ])
  const { cases, db, store } = fixture
  const both = behaviorPlan([SUM, LIST])
  const reviewId = fixture.approve(both)
  expect(store.get(reviewId)).toMatchObject({
    planDigest: planDigest(both),
    plan: { behavior: { records: { comparer: 'behavior-diff@2', entries: [] } } }
  })
  const entries = both.behavior?.records.entries ?? []
  expect(entries).toHaveLength(2)
  expect([...store.records(reviewId)]).toEqual(entries.map((item) => [item.input, item]))
  const stored = db.db
    .prepare(
      'SELECT record AS text FROM reviewer_records UNION ALL SELECT plan FROM reviewer_experiments'
    )
    .all()
  expect(stored).toHaveLength(3)
  expect(JSON.stringify(stored)).not.toMatch(/answer\.js|function_added|cohort/)

  const withdrawn = cases.list().find(({ facts }) => facts.family === 'sum')
  cases.withdraw(withdrawn?.caseKey ?? '', 'owner', 'It holds a customer name.')
  expect([...store.records(reviewId).keys()]).toEqual([contentDigest(LIST.participant)])
})

it('fixes the criteria with the first comparison on validation cases, and never reaches the holdout', async () => {
  const fixture = await open([
    [LIST, 'validation'],
    [SUM, 'holdout']
  ])
  const { experiments, runs, store } = fixture
  const shortlist = (promotion: Partial<BehaviorPlan['promotion']> = {}) => {
    const behavior = behaviorSettings([LIST])
    return behaviorPlan([LIST], {
      purpose: 'shortlist',
      runner: recorded([recording(LIST, 'a', []), recording(LIST, 'b', [])]),
      behavior: { ...behavior, promotion: { ...behavior.promotion, ...promotion } }
    })
  }
  const earlier = (reviewId: string) =>
    experiments.earlierComparisons(store.get(reviewId).experimentId ?? '')

  const first = fixture.approve(shortlist())
  const again = fixture.approve(shortlist())
  // Approved first and run last, so its reviewers may have learned from the other one.
  await runs.advance(again, () => true)
  expect(earlier(again)).toBe(0)
  await runs.advance(first, () => true)
  expect([earlier(first), earlier(again)]).toEqual([1, 0])
  // Reviews from before version 7 have no time.
  fixture.db.db
    .prepare('UPDATE reviewer_reviews SET ended_at = NULL WHERE review_id = ?')
    .run(again)
  expect(earlier(first)).toBe(1)

  expect(() => fixture.approve(shortlist({ minRecallGain: 0 }))).toThrow('shortlist_is_frozen')
  expect(() => fixture.approve(behaviorPlan([SUM], { purpose: 'qualification' }))).toThrow(
    'one_candidate_only'
  )
})

it('opens a database of version 6 with its reviews as they were, and adds records to it', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'reviewer-records-'))
  const fixture = await open([[SUM, 'development']], { directory })
  const reviewId = fixture.approve(
    comparisonPlan({ runner: recorded([recording(SUM, 'a', []), recording(SUM, 'b', null)]) })
  )
  await fixture.runs.advance(reviewId, () => true)
  const stored = (store: ReviewStore) => [store.get(reviewId), store.reviews(reviewId)]
  const before = stored(fixture.store)
  withoutWorkEvidence(fixture.db)
  fixture.db.db.exec(`DROP TABLE reviewer_records;
    ALTER TABLE reviewer_reviews DROP COLUMN tokens_json;
    ALTER TABLE reviewer_reviews DROP COLUMN ended_at; PRAGMA user_version = 6;`)

  const db = new EvaluationsDb(directory)
  cleanups.push(() => {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const store = new ReviewStore(db, fixture.vault, fixture.store.projectKey)
  expect(stored(store)).toEqual(before)
  expect(store.records(store.add(plan, [], 'owner')).size).toBe(1)
})
