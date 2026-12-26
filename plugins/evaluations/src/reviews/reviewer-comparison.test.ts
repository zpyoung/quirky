import { afterEach, expect, it } from 'vitest'
import { smallCase } from '../contracts/dataset-fixture'
import {
  comparisonPlan,
  openComparisonFixture,
  recorded,
  recording
} from '../contracts/reviewer-comparison-fixture'
import type { EvaluationCase } from '../dataset/evaluation-case'
import type { Partition } from '../dataset/family-partitions'
import { sampleComparison } from '../seeds/sample-comparison'
import sampleResults from '../seeds/sample-comparison.results.json'
import { SEED_CASES } from '../seeds/seed-cases'
import { developmentScore } from './development-score'
import { nextUndecided } from './review-judgement'
import { armSubject, parseReviewPlan } from './review-plan'
import type { Finding } from './review-report'

const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()))

async function open(...input: Parameters<typeof openComparisonFixture>) {
  const fixture = await openComparisonFixture(...input)
  cleanups.push(() => fixture.db.close())
  return fixture
}

const seed = (issue: string, label: string): EvaluationCase => {
  const found = SEED_CASES.find(
    ({ facts }) => facts.family.includes(issue) && facts.label === label
  )
  if (!found) {
    throw new Error(`Expected a case for ${issue}`)
  }
  return found
}
const finding = (path: string, line: number, expected: string, observed: string): Finding => ({
  path,
  line,
  severity: 'medium',
  expected,
  observed,
  reproduction: null,
  evidence: [{ path, line }]
})
const EMPTY = finding(
  'src/verify-change.js',
  7,
  'No test ran, so the verdict must be unverified.',
  'every() on an empty list returns true.'
)
const STALE = finding(
  'src/stage-gate.js',
  12,
  'A late result belongs to the run it was started for.',
  'It moves a replacement run on, because only the stage ID is compared.'
)
const ALARM = finding('src/verify-change.js', 5, 'Failures are counted.', 'A failure is dropped.')

const allSeeds = SEED_CASES.map((item): [EvaluationCase, Partition] => [item, 'development'])
const seedRecordings = [
  recording(seed('1011', 'defect'), 'a', [
    EMPTY,
    { ...EMPTY, line: 6, observed: 'An empty list counts as verified.' }
  ]),
  recording(seed('1011', 'clean-control'), 'a', [ALARM]),
  recording(seed('1012', 'defect'), 'a', []),
  recording(seed('1012', 'clean-control'), 'a', []),
  recording(seed('1013', 'defect'), 'a', null),
  recording(seed('1013', 'clean-control'), 'a', []),
  ...SEED_CASES.map((item) => recording(item, 'b', item === seed('1012', 'defect') ? [STALE] : []))
]

it('counts a repeated catch, a false alarm, a miss and a timeout exactly, on the same inputs', async () => {
  const fixture = await open(allSeeds)
  const reviewId = fixture.approve(comparisonPlan({ runner: recorded(seedRecordings) }))
  expect(await fixture.runs.advance(reviewId, () => true)).toBe('ended')

  const before = fixture.results(reviewId)
  expect(before.undecided).toBe(1)
  expect(before.arms[0]?.all).toMatchObject({
    unresolved: 1,
    precision: { count: 1, of: 1 },
    cleanFalsePositives: { count: 0, of: 2 },
    cleanUndecided: 1
  })
  fixture.rejectUndecided(reviewId)

  const { arms, combinations, exploratory } = fixture.results(reviewId)
  expect(exploratory).toBe(true)
  expect(arms[0]?.all).toMatchObject({
    planned: 6,
    completed: 5,
    notRun: 0,
    incomplete: [{ reason: 'timed_out', count: 1 }],
    recall: { count: 1, of: 2 },
    recallWithIncomplete: { count: 1, of: 3 },
    precision: { count: 1, of: 2 },
    cleanFalsePositives: { count: 1, of: 3 },
    duplicates: 1,
    falseAlarms: 1,
    unresolved: 0,
    severityAgreed: { count: 0, of: 1 },
    recallByRepeat: null
  })
  expect(arms[1]?.all).toMatchObject({
    completed: 6,
    recall: { count: 1, of: 3 },
    precision: { count: 1, of: 1 },
    cleanFalsePositives: { count: 0, of: 3 }
  })
  expect(combinations).toMatchObject([
    {
      pairs: { count: 5, of: 6 },
      uniqueDefects: 1,
      sharedCatches: 0,
      addedFalseAlarms: 0,
      addedSpend: { totals: [{ currency: 'USD', micros: '600000' }], quality: 'reported' }
    }
  ])

  const { groups } = fixture.judge(reviewId)
  expect(groups.every(({ finding: { located } }) => located)).toBe(true)
  expect(groups.filter(({ decidedBy }) => decidedBy === 'rule')).toMatchObject(
    expect.arrayContaining([
      expect.objectContaining({ target: 'empty-means-verified' }),
      expect.objectContaining({ target: 'stage-id-is-not-identity' })
    ])
  )
  const reviews = fixture.store.reviews(reviewId)
  for (const taskId of new Set(reviews.map((review) => review.taskId))) {
    const inputs = reviews.filter((review) => review.taskId === taskId).map(({ input }) => input)
    expect(inputs).toHaveLength(2)
    expect(inputs[0]).not.toBeNull()
    expect(inputs[0]).toEqual(inputs[1])
  }
})

it('leaves a finding undecided when its place or its reason doesn’t fit, and hides who reported it', async () => {
  const defect = seed('1012', 'defect')
  const fixture = await open([[defect, 'development']])
  const wrongReason = finding('src/stage-gate.js', 13, 'Use tabs.', 'Spaces are used.')
  const reviewId = fixture.approve(
    comparisonPlan({
      runner: recorded([
        recording(defect, 'a', [{ ...STALE, line: 400 }]),
        recording(defect, 'b', [wrongReason])
      ])
    })
  )
  await fixture.runs.advance(reviewId, () => true)
  const undecided = nextUndecided(fixture.store.get(reviewId), fixture.judge(reviewId))
  expect(undecided.remaining).toBe(2)
  expect(JSON.stringify(undecided)).not.toMatch(/armId|Reviewer a|Reviewer b|repeat/)
  expect(fixture.results(reviewId).arms.map(({ all }) => all.recall)).toEqual([
    { count: 0, of: 1 },
    { count: 0, of: 1 }
  ])
  expect(
    fixture
      .judge(reviewId)
      .groups.map((group) => group.finding.located)
      .sort()
  ).toEqual([false, true])
})

it('gives a search only settled totals, which a holdout case can’t change', async () => {
  const sum = smallCase('sum', 'defect', 3)
  const plan = comparisonPlan({
    runner: recorded([
      recording(sum, 'a', [finding('answer.js', 1, 'It returns 3.', 'It returns 4.')]),
      recording(sum, 'b', [])
    ])
  })
  const [first] = plan.arms
  if (!first) {
    throw new Error('Expected a reviewer')
  }
  const scores: string[] = []
  for (const holdoutAnswer of [7, 9]) {
    const fixture = await open([
      [sum, 'development'],
      [smallCase('sort', 'defect', holdoutAnswer), 'holdout']
    ])
    const reviewId = fixture.approve(plan)
    await fixture.runs.advance(reviewId, () => true)
    const score = () =>
      developmentScore(fixture.experiments, fixture.store, reviewId, armSubject(first))
    expect(score()).toMatchObject({ state: 'unsettled', metrics: null })
    fixture.rejectUndecided(reviewId)
    expect(score()).toMatchObject({
      state: 'settled',
      metrics: { all: { falseAlarms: 1, recall: { count: 0, of: 1 } } }
    })
    scores.push(JSON.stringify(score()))
    const { cases } = fixture.judge(reviewId)
    for (const { caseKey, taskId, title } of cases) {
      expect(scores.at(-1)).not.toContain(caseKey)
      expect(scores.at(-1)).not.toContain(taskId)
      expect(scores.at(-1)).not.toContain(title)
    }
    expect(scores.at(-1)).not.toMatch(/returns|wrong-answer|answer\.js/)
  }
  expect(scores[0]).toBe(scores[1])
})

it('tells a search nothing about the other reviewer', async () => {
  const sum = smallCase('sum', 'defect', 3)
  const [first, second] = comparisonPlan().arms
  if (!first || !second) {
    throw new Error('Expected two reviewers')
  }
  const scores = []
  for (const marker of ['MARKER-ONE', 'MARKER-TWO']) {
    const fixture = await open([[sum, 'development']])
    const reviewId = fixture.approve(
      comparisonPlan({
        arms: [first, { ...second, name: marker, prompt: marker }],
        runner: recorded([
          recording(sum, 'a', [finding('answer.js', 1, 'It returns 3.', 'It returns 4.')]),
          recording(
            sum,
            'b',
            marker === 'MARKER-ONE' ? [] : [finding('answer.js', 1, marker, marker)]
          )
        ])
      })
    )
    await fixture.runs.advance(reviewId, () => true)
    fixture.rejectUndecided(reviewId)
    const score = developmentScore(fixture.experiments, fixture.store, reviewId, armSubject(first))
    expect(score.state).toBe('settled')
    expect(JSON.stringify(score)).not.toContain(marker)
    scores.push(score.metrics)
  }
  expect(scores[0]).not.toBeNull()
  expect(scores[1]).toEqual(scores[0])
})

it('keeps results on validation cases from a search, and retires those cases when one starts', async () => {
  const [sum, list] = [smallCase('sum', 'defect', 3), smallCase('list', 'defect', 5)]
  const fixture = await open([
    [sum, 'development'],
    [list, 'validation']
  ])
  const plan = comparisonPlan({
    purpose: 'shortlist',
    runner: recorded([recording(list, 'a', [])])
  })
  const reviewId = fixture.approve(plan)
  await fixture.runs.advance(reviewId, () => true)
  expect(() =>
    developmentScore(fixture.experiments, fixture.store, reviewId, 'a@anything')
  ).toThrow('evaluators_only')
  // Nobody recorded reviewer b, which must not look like a clean pass.
  expect(fixture.results(reviewId).arms[1]?.all).toMatchObject({ completed: 0, notRun: 1 })

  const [validation] = fixture.judge(reviewId).cases
  fixture.approve(comparisonPlan())
  expect(fixture.cases.get(validation?.caseKey ?? '').exposures).toMatchObject([
    { kind: 'informed-search' }
  ])
})

it('erases what reviews quote when a case is withdrawn, and stops counting them as completed', async () => {
  const defect = smallCase('sum', 'defect', 3)
  const fixture = await open([[defect, 'development']])
  const quote = finding('answer.js', 1, 'Quoted requirement.', 'Quoted secret.')
  const reviewId = fixture.approve(
    comparisonPlan({
      runner: recorded([recording(defect, 'a', [quote]), recording(defect, 'b', [])])
    })
  )
  await fixture.runs.advance(reviewId, () => true)
  fixture.rejectUndecided(reviewId)
  const [reviewed] = fixture.judge(reviewId).cases
  fixture.cases.withdraw(reviewed?.caseKey ?? '', 'owner', 'It holds a customer name.')

  expect(fixture.store.recordings(reviewId).size).toBe(0)
  expect(fixture.store.rulings(reviewId)).toEqual([])
  expect(fixture.judge(reviewId).groups).toEqual([])
  expect(fixture.results(reviewId).arms[0]?.all).toMatchObject({
    completed: 0,
    incomplete: [{ reason: 'erased', count: 1 }]
  })
})

it('refuses reviewers that differ in more than the named setting', () => {
  const plan = comparisonPlan()
  const [first, second] = plan.arms
  expect(() => parseReviewPlan({ ...plan, arms: [first, { ...second, effort: 'low' }] })).toThrow(
    'arms_not_matched: b: prompt, effort'
  )
  expect(() => parseReviewPlan({ ...plan, change: null })).toThrow('arms_not_matched')
})

it('reproduces the sample comparison in the README', async () => {
  const fixture = await open(allSeeds)
  const reviewId = fixture.approve(sampleComparison)
  await fixture.runs.advance(reviewId, () => true)
  fixture.rejectUndecided(reviewId)
  expect(fixture.results(reviewId)).toEqual(sampleResults)
})
