import { afterEach, expect, it } from 'vitest'
import { openDatasetFixture, smallCase } from '../contracts/dataset-fixture'
import { SEED_CASES } from '../seeds/seed-cases'
import { STALE_COMPLETION } from '../seeds/stale-completion'
import type { EvaluationCase } from './evaluation-case'
import type { Partition } from './family-partitions'
import { releaseBlockers } from './release-claim'

const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()))

type Datasets = Awaited<ReturnType<typeof openDatasetFixture>>
const PARTITIONS: Record<string, Partition> = {
  sum: 'development',
  list: 'validation',
  sort: 'holdout',
  trim: 'holdout',
  join: 'holdout'
}

async function open() {
  const datasets = await openDatasetFixture()
  cleanups.push(() => datasets.db.close())
  return datasets
}

/** A frozen set just large enough for a release claim. */
async function frozen(holdoutAnswer = 7) {
  const datasets = await open()
  for (const [family, partition] of Object.entries(PARTITIONS)) {
    for (const answer of partition === 'holdout' ? [holdoutAnswer, holdoutAnswer + 10] : [3]) {
      datasets.admit(smallCase(family, 'defect', answer))
      datasets.admit(smallCase(family, 'clean-control', answer))
    }
  }
  const { freezeId } = datasets.partitions.freeze(PARTITIONS, 'owner')
  return { ...datasets, freezeId }
}

async function runAll(
  { experiments }: Datasets,
  freezeId: string,
  purpose: 'search' | 'shortlist' | 'qualification',
  subject = 'candidate-a'
) {
  const { experimentId } = experiments.register(freezeId, purpose, [subject])
  for (const { taskId } of experiments.tasks(experimentId)) {
    await experiments.score(experimentId, taskId, subject, null)
  }
  return experimentId
}

/** A copy with every name changed, under a family of its own. */
function renamed([source]: EvaluationCase[]): EvaluationCase {
  if (!source) {
    throw new Error('Expected a case')
  }
  const text = JSON.stringify(source)
    .replaceAll('checkStage', 'inspectStep')
    .replaceAll('store', 'ledger')
    .replaceAll('latest', 'fresh')
    .replaceAll('issue-1012-stale-completion', 'late-callback')
    .replaceAll('#1012', '#2')
  return JSON.parse(text)
}

it('refuses a freeze that puts related cases or a renamed copy in two partitions', async () => {
  const copied = await open()
  STALE_COMPLETION.forEach((item) => copied.admit(item))
  copied.admit(renamed(STALE_COMPLETION))
  const [family = ''] = STALE_COMPLETION.map(({ facts }) => facts.family)
  const split = { [family]: 'development', 'late-callback': 'holdout' } as const
  expect(() => copied.partitions.freeze(split, 'owner')).toThrow('duplicate_across_partitions')

  const related = await open()
  related.admit(smallCase('sum', 'defect', 1, '#9'))
  related.admit(smallCase('list', 'defect', 2, '#9'))
  expect(() =>
    related.partitions.freeze({ sum: 'development', list: 'validation' }, 'owner')
  ).toThrow('related_across_partitions')
  related.partitions.freeze({ sum: 'development' }, 'owner')
  expect(() => related.partitions.freeze({ sum: 'holdout' }, 'owner')).toThrow(
    'family_already_used'
  )
})

it('gives a search development feedback only, which no holdout case can change', async () => {
  const feedback = async (holdoutAnswer: number) => {
    const datasets = await frozen(holdoutAnswer)
    const { experiments, freezeId } = datasets
    const experimentId = await runAll(datasets, freezeId, 'search')
    // Task IDs are random, and so is their order.
    const comparable = (rows: { taskId: string }[]) =>
      rows.map((row) => JSON.stringify({ ...row, taskId: 'task' })).toSorted()
    const { tasks, ...counts } = experiments.searchFeedback(experimentId, 'candidate-a')
    return JSON.stringify([
      counts,
      comparable(tasks),
      comparable(experiments.tasks(experimentId)),
      experiments.searchDatasetDigest(experimentId)
    ])
  }
  const first = await feedback(7)
  expect(first).toContain('"passed":1,"failed":1,"unavailable":0')
  expect(first).not.toMatch(/case-|sort|trim|join|list|holdout|validation|clean-control/)
  expect(await feedback(40)).toBe(first)
})

it('keeps validation and holdout results from a search, and retires cases whose results came first', async () => {
  const datasets = await frozen()
  const { cases, experiments, partitions, freezeId } = datasets
  expect(() => experiments.register(freezeId, 'qualification', ['candidate-a'])).toThrow(
    'candidate_not_shortlisted'
  )
  const shortlist = await runAll(datasets, freezeId, 'shortlist')
  expect(() => experiments.searchFeedback(shortlist, 'candidate-a')).toThrow('evaluators_only')
  expect(() => experiments.register(freezeId, 'shortlist', ['candidate-b'])).toThrow(
    'shortlist_is_frozen'
  )
  const qualification = await runAll(datasets, freezeId, 'qualification')
  expect(() => experiments.searchFeedback(qualification, 'candidate-a')).toThrow('evaluators_only')
  const claim = () =>
    releaseBlockers(cases, partitions, experiments, { freezeId, subject: 'candidate-a' })
  expect(claim()).toEqual([])
  expect(
    releaseBlockers(cases, partitions, experiments, { freezeId, subject: 'candidate-b' })
  ).toEqual(['not_tested_on_holdout'])

  experiments.register(freezeId, 'search', ['candidate-c'])
  expect(claim()).toEqual(['holdout_exposed'])
  expect(() => partitions.freeze(PARTITIONS, 'owner')).toThrow('case_retired')
})

it('blocks a release claim on published or too few holdout cases', async () => {
  const { admit, cases, partitions, experiments } = await open()
  SEED_CASES.forEach((seed) => admit(seed))
  const families = [...new Set(SEED_CASES.map(({ facts }) => facts.family))]
  const [first = '', second = '', third = ''] = families
  const { shortfalls } = partitions.freeze(
    { [first]: 'development', [second]: 'validation', [third]: 'holdout' },
    'owner'
  )
  expect(shortfalls).toContainEqual({
    partition: 'holdout',
    reason: 'too_few_cases',
    detail: '1/3 families, 1/5 defects, 1/5 controls'
  })
  expect(releaseBlockers(cases, partitions, experiments)).toEqual([
    'holdout_too_small',
    'holdout_published'
  ])
})

it('marks experiments unreplayable once a case is redacted, and needs a new review', async () => {
  const datasets = await frozen()
  const { cases, experiments, partitions, freezeId } = datasets
  const experimentId = await runAll(datasets, freezeId, 'search')
  const development = cases
    .list()
    .find(({ facts }) => facts.family === 'sum' && facts.label === 'defect')
  if (!development) {
    throw new Error('Expected the case')
  }
  cases.redact(development.caseKey, ['returns 3'], 'owner', 'It names a customer.')

  expect(cases.get(development.caseKey)).toMatchObject({
    revision: 2,
    status: 'draft',
    verified: 'not-run',
    body: { participant: { requirements: 'sum() [redacted].' } }
  })
  expect(cases.get(development.caseKey, 1)).toMatchObject({
    digest: development.digest,
    status: 'withdrawn',
    body: null
  })
  expect(experiments.get(experimentId).unreplayableReason).toBe('case_redacted')
  await expect(experiments.score(experimentId, 'any', 'candidate-a', null)).rejects.toThrow(
    'experiment_unreplayable'
  )
  expect(partitions.get(freezeId).members).toHaveLength(16)
})
