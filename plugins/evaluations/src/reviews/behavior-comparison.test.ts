import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  addedFunctionRecord,
  behaviorPlan,
  claimed,
  decideSample,
  describing
} from '../contracts/behavior-comparison-fixture'
import { smallCase } from '../contracts/dataset-fixture'
import {
  comparisonPlan,
  openComparisonFixture,
  recorded,
  recording
} from '../contracts/reviewer-comparison-fixture'
import type { EvaluationCase } from '../dataset/evaluation-case'
import type { Partition } from '../dataset/family-partitions'
import { BEHAVIOR_CASES } from '../seeds/behavior-cases'
import { behaviorSample } from '../seeds/behavior-sample'
import sampleResults from '../seeds/behavior-sample.results.json'
import type { Finding } from './review-report'
import type { Reviewer, ReviewRequest } from './reviewer'
import { REPORT_FILE } from './reviewer-brief'

const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()))

async function open(
  cases: readonly EvaluationCase[],
  options?: Parameters<typeof openComparisonFixture>[1]
) {
  const fixture = await openComparisonFixture(
    cases.map((item): [EvaluationCase, Partition] => [item, 'development']),
    options
  )
  cleanups.push(() => fixture.db.close())
  return fixture
}

const FIRST = () => 0
const LAST = (below: number) => below - 1

const counts = (shares: { count: number; of: number }[]) =>
  shares.map(({ count, of }) => `${count}/${of}`).join(' ')

it('replays the sample in any order to the same numbers, for every kind of case', async () => {
  const orders: string[] = []
  for (const pick of [FIRST, LAST]) {
    const fixture = await open(BEHAVIOR_CASES, { pick })
    const reviewId = fixture.approve(behaviorSample())
    await fixture.runs.advance(reviewId, () => true)
    expect(fixture.results(reviewId)).toMatchObject({
      undecided: 2,
      undecidedClaims: 7,
      behavior: null
    })
    expect(decideSample(fixture, reviewId)).toBe(7)
    expect(fixture.results(reviewId)).toEqual(sampleResults)
    const titles = new Map(fixture.judge(reviewId).cases.map((item) => [item.taskId, item.title]))
    orders.push(
      fixture.store
        .reviews(reviewId)
        .map(({ taskId, armId }) => `${titles.get(taskId)} ${armId}`)
        .join('\n')
    )
  }
  expect(orders[0]).not.toBe(orders[1])

  // Worked out by hand from the reports, so that the stored file can't be adjusted to the code.
  const { arms, behavior } = sampleResults
  expect(arms.map(({ all }) => [all.completed, all.duplicates])).toEqual([
    [7, 1],
    [8, 0]
  ])
  expect(
    behavior.arms.map((arm) => counts([arm.recall, arm.precision, arm.cleanFalsePositives]))
  ).toEqual(['2/3 2/3 1/4', '2/3 2/3 1/5'])
  expect(behavior.arms).toMatchObject([
    {
      claims: { supported: 2, inferred: 1, wrong: 0 },
      changes: { covered: 3, misstated: 0, omitted: 10, of: 13 },
      incomplete: [{ reason: 'timed_out', count: 1 }]
    },
    {
      claims: { supported: 3, inferred: 1, wrong: 2 },
      changes: { covered: 4, misstated: 2, omitted: 8, of: 14 },
      incomplete: []
    }
  ])
  expect(
    behavior.categories.map((row) => [
      row.category,
      ...row.arms.map((arm) =>
        counts([
          arm.recall,
          arm.precision,
          arm.cleanFalsePositives,
          { count: arm.completed, of: arm.planned }
        ])
      ),
      [row.gainedDefects, row.lostDefects, row.addedFalseAlarms, row.avoidedFalseAlarms].join(' '),
      counts([row.pairs])
    ])
  ).toEqual([
    ['retry-policy', '0/1 0/0 0/1 2/2', '1/1 1/2 1/1 2/2', '1 0 1 0', '2/2'],
    ['exception-handling', '1/1 1/1 0/1 2/2', '1/1 1/1 0/1 2/2', '0 0 0 0', '2/2'],
    ['ipc-dispatch', '1/1 1/1 0/0 1/2', '0/1 0/0 0/1 2/2', '0 1 0 0', '1/2'],
    ['clean-refactor', '0/0 0/0 0/1 1/1', '0/0 0/0 0/1 1/1', '0 0 0 0', '1/1'],
    ['false-objection', '0/0 0/1 1/1 1/1', '0/0 0/0 0/1 1/1', '0 0 0 1', '1/1']
  ])
  expect(behavior.paired).toMatchObject({
    pairs: { count: 7, of: 8 },
    gainedDefects: 1,
    lostDefects: 1,
    addedFalseAlarms: 1,
    avoidedFalseAlarms: 1
  })
  expect(behavior.records.coverage).toEqual({ count: 13, of: 14 })
  expect(behavior.promotion).toMatchObject({
    outcome: 'not-judged',
    reasons: ['scripted', 'development']
  })
}, 60_000)

it('replays a plan in the same project to the same report, and says that it isn’t the first', async () => {
  const fixture = await open(BEHAVIOR_CASES)
  const replay = async () => {
    const reviewId = fixture.approve(behaviorSample())
    await fixture.runs.advance(reviewId, () => true)
    decideSample(fixture, reviewId)
    return reviewId
  }
  const [first, second] = [await replay(), await replay()]
  expect(fixture.results(second)).toEqual({ ...sampleResults, earlierComparisons: 1 })
  expect(fixture.results(first)).toEqual(sampleResults)
}, 60_000)

it('replays repeats that found equally little in any order to the same numbers', async () => {
  const cases = [smallCase('sum', 'defect', 3), smallCase('list', 'defect', 5)]
  const runner = recorded(
    cases.flatMap((item, index) =>
      ['a', 'b'].flatMap((id) =>
        [1, 2].map((repeat) => recording(item, id, index + repeat === 3 ? null : [], repeat))
      )
    )
  )
  for (const pick of [FIRST, LAST]) {
    const fixture = await open(cases, { pick })
    const reviewId = fixture.approve(behaviorPlan(cases, { runner, repeats: 2 }))
    await fixture.runs.advance(reviewId, () => true)
    for (const { all } of fixture.results(reviewId).arms) {
      expect(all.recallByRepeat).toEqual({
        lowest: { count: 0, of: 1 },
        highest: { count: 0, of: 2 }
      })
    }
  }
})

const finding = (line: number, observed: string): Finding => ({
  path: 'answer.js',
  line,
  severity: 'medium',
  expected: 'The answer stays correct.',
  observed,
  reproduction: null,
  evidence: [{ path: 'answer.js', line: 1 }]
})

it('groups findings alike whichever reviewer went first', async () => {
  const control = smallCase('sum', 'clean-control', 3)
  const text = 'Rounding drops decimals silently.'
  // The middle one is close to both others, which are too far apart to be one finding.
  const runner = recorded([
    recording(control, 'a', [finding(1, text), finding(5, text)]),
    recording(control, 'b', [finding(3, text)])
  ])
  const results = []
  const starters: (string | undefined)[] = []
  for (const pick of [FIRST, LAST]) {
    const fixture = await open([control], { pick })
    const reviewId = fixture.approve(behaviorPlan([control], { runner }))
    await fixture.runs.advance(reviewId, () => true)
    starters.push(fixture.store.reviews(reviewId)[0]?.armId)
    expect(fixture.judge(reviewId).groups).toHaveLength(2)
    fixture.rejectUndecided(reviewId)
    results.push(fixture.results(reviewId))
  }
  expect([...starters].sort()).toEqual(['a', 'b'])
  expect(results[0]).toEqual(results[1])
})

const SUM = smallCase('sum', 'defect', 3)

function filesIn(directory: string): [string, string][] {
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.parentPath.includes('.git'))
    .map((entry): [string, string] => {
      const path = join(entry.parentPath, entry.name)
      return [path.slice(directory.length), readFileSync(path, 'utf8')]
    })
    .sort(([left], [right]) => left.localeCompare(right))
}

/** Remembers what each reviewer was given, and answers with an empty report. */
function watching(start?: () => void) {
  const given = new Map<string, { brief: string; files: [string, string][] }>()
  const requests: ReviewRequest[] = []
  const reviewer: Reviewer = {
    start: async (request) => {
      requests.push(request)
      given.set(request.arm.id, { brief: request.brief, files: filesIn(request.directory) })
      start?.()
      writeFileSync(
        join(request.directory, REPORT_FILE),
        JSON.stringify({ version: 1, findings: [] })
      )
      return { sessionId: `session-${requests.length}`, problem: null, startedAt: null }
    },
    poll: async () => ({ state: 'ended', durationMs: 1000 }),
    stop: async () => ({ spend: null, tokens: null })
  }
  return { reviewer, given, requests }
}

it('gives reviewers the same input whatever the case is called and whatever its answers are', async () => {
  const relabelled: EvaluationCase = {
    ...SUM,
    facts: { ...SUM.facts, title: 'Harmless cleanup', family: 'cleanup', label: 'clean-control' },
    answers: {
      ...SUM.answers,
      expected: 'Nothing changes for callers.',
      tests: [{ path: 'other-check.js', text: 'process.exit(0)\n' }],
      checks: ['still-works'],
      defects: [],
      reference: null,
      behavior: {
        category: 'clean-refactor',
        expected: [
          {
            id: 'function-moved',
            path: 'answer.js',
            line: 1,
            basis: 'observed',
            statement: 'The function lives in another file.',
            recordedAs: []
          }
        ]
      }
    }
  }
  const seen: { given: ReturnType<typeof watching>['given']; inputs: unknown }[] = []
  for (const item of [SUM, relabelled]) {
    const { reviewer, given } = watching()
    const fixture = await open([item], { reviewer, pick: FIRST })
    const reviewId = fixture.approve(behaviorPlan([SUM]))
    await fixture.runs.advance(reviewId, () => true)
    const inputs = fixture.store.reviews(reviewId).map(({ armId, input }) => ({ armId, input }))
    expect(inputs.every(({ input }) => input?.brief && input.commit)).toBe(true)
    seen.push({ given, inputs })
  }
  const first = seen[0]?.given
  expect(first?.size).toBe(2)
  expect(first?.get('a')?.files).toContainEqual([
    '/repository/answer.js',
    'export const sum = () => 4\n'
  ])
  expect(seen[1]).toEqual(seen[0])

  const [plain, informed] = ['a', 'b'].map((id) => first?.get(id)?.brief ?? '')
  const record = JSON.stringify(addedFunctionRecord(SUM))
  expect(plain).not.toContain('Behaviour records')
  expect(informed).toContain(record)
  // Without the section about records, both were told exactly the same.
  const [start = '', rest = ''] = informed?.split('# Behaviour records') ?? []
  expect(start + rest.slice(rest.indexOf(record) + record.length).trimStart()).toBe(plain)
})

it('never counts an unfinished or undecided review of a clean case as a clean pass', async () => {
  const controls = ['late', 'garbled', 'forgotten', 'doubtful', 'fine'].map((family) =>
    smallCase(family, 'clean-control', 3)
  )
  const [late, garbled, forgotten, doubtful, fine] = controls
  if (!late || !garbled || !forgotten || !doubtful || !fine) {
    throw new Error('Expected five controls')
  }
  const fixture = await open(controls)
  const reviewId = fixture.approve(
    behaviorPlan(controls, {
      runner: recorded([
        ...controls.map((item) => recording(item, 'a', [])),
        recording(late, 'b', null),
        { ...recording(garbled, 'b', []), report: 'I found nothing.' },
        recording(forgotten, 'b', []),
        recording(doubtful, 'b', [finding(1, 'The value looks odd here.')]),
        recording(fine, 'b', [])
      ])
    })
  )
  fixture.db.db.prepare('DELETE FROM reviewer_records WHERE ordinal = ?').run(2)
  await fixture.runs.advance(reviewId, () => true)

  const reasons = fixture.store.reviews(reviewId).flatMap(({ reason }) => reason ?? [])
  expect(reasons.sort()).toEqual(['records_missing', 'timed_out', 'unusable_report'])
  const second = () => fixture.results(reviewId).arms[1]?.all
  expect(second()).toMatchObject({
    completed: 2,
    // Without its record the review never started.
    notRun: 1,
    incomplete: [
      { reason: 'timed_out', count: 1 },
      { reason: 'unusable_report', count: 1 }
    ],
    cleanFalsePositives: { count: 0, of: 1 },
    cleanUndecided: 1
  })
  fixture.rejectUndecided(reviewId)
  expect(second()?.cleanFalsePositives).toEqual({ count: 1, of: 2 })
  expect(fixture.results(reviewId).behavior).toMatchObject({
    arms: [
      { cleanFalsePositives: { count: 0, of: 5 } },
      { cleanFalsePositives: { count: 1, of: 2 } }
    ],
    paired: { pairs: { count: 2, of: 5 } },
    records: { cases: { count: 4, of: 5 }, preparation: { measured: 4, missing: 1 } }
  })
})

it('takes claims only from reviewers that were asked for them', async () => {
  const control = smallCase('sum', 'clean-control', 3)
  const runner = recorded(
    ['a', 'b'].map((id) => describing(control, id, [], [claimed('Adds a function.')]))
  )
  const fixture = await open([control])
  const ended = async (plan: Parameters<typeof fixture.approve>[0]) => {
    const reviewId = fixture.approve(plan)
    await fixture.runs.advance(reviewId, () => true)
    return fixture.store.reviews(reviewId).map(({ state, reason }) => [state, reason])
  }
  expect(await ended(behaviorPlan([control], { runner }))).toEqual([
    ['completed', null],
    ['completed', null]
  ])
  expect(await ended(comparisonPlan({ runner }))).toEqual([
    ['incomplete', 'unusable_report'],
    ['incomplete', 'unusable_report']
  ])
})

it.each<[string, string, (id: string, fixture: Awaited<ReturnType<typeof open>>) => void]>([
  [
    'records_missing',
    'its record is gone',
    (_id, { db }) => db.db.prepare('DELETE FROM reviewer_records').run()
  ],
  [
    'input_differs',
    'its record is another one',
    (id, { db, vault, store }) => {
      const [entry] = store.records(id).values()
      const other = vault.seal(
        JSON.stringify({ ...entry, answer: { ...entry?.answer, total: 9 } }),
        `${id}/record`,
        false
      )
      db.db.prepare('UPDATE reviewer_records SET record = ?').run(other)
    }
  ]
])(
  'ends a review as %s when %s after a crash, and never asks again',
  async (reason, _name, alter) => {
    let crashes = 0
    const { reviewer, requests } = watching(() => {
      if (requests.at(-1)?.arm.id === 'b') {
        crashes += 1
        throw new Error('The app quit')
      }
    })
    const fixture = await open([SUM], { reviewer })
    const reviewId = fixture.approve(behaviorPlan([SUM]))
    await expect(fixture.runs.advance(reviewId, () => true)).rejects.toThrow('The app quit')
    alter(reviewId, fixture)
    await fixture.runs.advance(reviewId, () => true)

    expect(crashes).toBe(1)
    expect(requests.map(({ arm }) => arm.id).sort()).toEqual(['a', 'b'])
    expect(fixture.store.reviews(reviewId).find(({ armId }) => armId === 'b')).toMatchObject({
      state: 'incomplete',
      reason,
      ran: true
    })
  }
)
