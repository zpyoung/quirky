import { afterEach, expect, it, vi } from 'vitest'
import { openDatasetFixture, smallCase } from '../contracts/dataset-fixture'
import type { EvidenceBasis } from '../evidence/evidence-records'
import { ATTEMPT_FOLDER } from '../experiments/attempt-folder-record'
import { openRecords } from '../records/sealed-records'
import { BASELINE, baseline, rules } from '../search/frontier-scenario.fixture'
import { loadFrontier, publishFrontier } from '../search/frontier-store'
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

it('tests a named attempt once, however often it is asked for', async () => {
  const datasets = await frozen()
  const { db, experiments, freezeId, workspaces } = datasets
  const testRuns = vi.spyOn(workspaces, 'withEvaluatorDirectory')
  const { experimentId } = experiments.register(freezeId, 'search', ['candidate-a'])
  const [{ taskId }] = experiments.tasks(experimentId)
  const attempt = (submission: string | null, number: number) =>
    experiments.score(
      experimentId,
      taskId,
      'candidate-a',
      submission === null
        ? null
        : { kind: 'files', files: [{ path: 'answer.js', text: submission }] },
      number
    )
  await Promise.all([attempt(null, 1), attempt(null, 1)])
  const stored = () =>
    db.db.prepare('SELECT attempt, outcome FROM dataset_results ORDER BY attempt').all()
  const first = stored()
  expect(first).toHaveLength(1)

  // A retry after a crash can't replace the result, whatever it hands in.
  await attempt('not JavaScript', 1)
  expect(stored()).toEqual(first)
  expect(testRuns).toHaveBeenCalledOnce()
  await attempt(null, 2)
  expect(stored()).toMatchObject([{ attempt: 1 }, { attempt: 2 }])
})

it('stores no result of a case that was erased while its tests ran', async () => {
  const { cases, db, experiments, freezeId } = await frozen()
  const { experimentId } = experiments.register(freezeId, 'search', ['candidate-a'])
  const [{ taskId, caseKey }] = experiments.evaluatorTasks(experimentId)
  const testing = experiments.score(experimentId, taskId, 'candidate-a', null, 1)
  cases.withdraw(caseKey, 'owner', 'It names a customer.')
  await expect(testing).rejects.toThrow('case_withdrawn')
  expect(db.db.prepare('SELECT 1 FROM dataset_results').all()).toEqual([])
})

it('measures a baseline on the holdout without counting it as a candidate', async () => {
  const datasets = await frozen()
  const { cases, experiments, partitions, freezeId } = datasets
  await runAll(datasets, freezeId, 'shortlist')
  const register = (subjects: string[], baselineSubject?: string) =>
    experiments.register(freezeId, 'qualification', subjects, baselineSubject)
  const { experimentId, subjects } = register(['candidate-a'], 'baseline')
  expect(subjects).toEqual(['candidate-a', 'baseline'])
  expect(() => register(['candidate-a', 'candidate-b'], 'baseline')).toThrow('one_candidate_only')
  expect(() => register(['candidate-a'], 'another-baseline')).toThrow('holdout_already_used')
  register(['candidate-a'], 'baseline')

  const blockers = (subject: string) =>
    releaseBlockers(cases, partitions, experiments, { freezeId, subject })
  for (const { taskId } of experiments.tasks(experimentId)) {
    await experiments.score(experimentId, taskId, 'baseline', null, 1)
  }
  expect(blockers('candidate-a')).toEqual(['results_missing'])
  expect(blockers('baseline')).toEqual(['not_tested_on_holdout'])
  for (const { taskId } of experiments.tasks(experimentId)) {
    await experiments.score(experimentId, taskId, 'candidate-a', null, 1)
  }
  expect(blockers('candidate-a')).toEqual([])
}, 60_000)

it('names the freeze to evaluators and only the cases to a search', async () => {
  const { experiments, freezeId } = await frozen()
  const dataset = (purpose: 'search' | 'shortlist') =>
    experiments.dataset(experiments.register(freezeId, purpose, ['candidate-a']).experimentId)
  expect(dataset('shortlist')).toMatchObject({ id: freezeId, revision: 1 })
  expect(dataset('shortlist')).toEqual(dataset('shortlist'))
  expect(JSON.stringify(dataset('search'))).not.toContain(freezeId)
})

it('takes results, open attempts and answers of an erased case out of use', async () => {
  const datasets = await frozen()
  const { cases, db, experiments, freezeId, vault, workspaces } = datasets
  const { projectKey } = cases
  const { experimentId } = experiments.register(freezeId, 'shortlist', ['candidate-a'])
  const records = openRecords(db, vault)
  const basis = { ...rules.basis, dataset: experiments.dataset(experimentId) }
  const publish = (id: string, changed: EvidenceBasis) => {
    const published = publishFrontier(
      records,
      projectKey,
      {
        rules: { ...rules, id, basis: changed },
        entries: [{ ...baseline, basis: changed }],
        baselineDigest: BASELINE
      },
      20
    )
    if (!published.ok) {
      throw new Error('not_published')
    }
    return published.key
  }
  const affected = publish('frontier-1', basis)
  const unaffected = publish('frontier-2', rules.basis)

  const folders = []
  for (const { taskId } of experiments.tasks(experimentId)) {
    const { id: workspaceId } = await workspaces.openForParticipant(
      smallCase('list', 'defect').participant
    )
    const key = { projectKey, kind: ATTEMPT_FOLDER, stateId: workspaceId }
    const state = {
      experimentId: 'experiment_1',
      operationId: `operation-${workspaceId}`,
      taskId,
      arm: 'candidate-a',
      repeat: 1,
      phase: 'open'
    }
    records.openState(key, { documentDigest: null, state, at: 1 })
    folders.push(key)
  }
  const erased = cases.list().find(({ facts }) => facts.family === 'list')
  db.db
    .prepare(
      'INSERT INTO reviewer_recordings (project_key, review_id, ordinal, recording) VALUES (?, ?, 0, ?)'
    )
    .run(
      projectKey,
      'experiment_1',
      vault.seal(
        JSON.stringify({ input: erased?.participantDigest }),
        'experiment_1/recording',
        false
      )
    )

  cases.withdraw(erased?.caseKey ?? '', 'owner', 'It names a customer.')
  const eventsOf = (key: typeof affected) => loadFrontier(records, key)?.record.events
  expect(eventsOf(affected)).toMatchObject([
    { kind: 'dataset-withdrawn', subject: basis.dataset.digest }
  ])
  expect(eventsOf(unaffected)).toEqual([])
  const phases = folders.map((key) => records.state(key))
  expect(phases.filter((stored) => stored?.isOpen)).toHaveLength(folders.length - 1)
  expect(phases.find((stored) => !stored?.isOpen)?.state).toMatchObject({ phase: 'missing' })
  expect(db.db.prepare('SELECT 1 FROM reviewer_recordings').all()).toEqual([])
  await workspaces.closeEndedAttempts()
  const kept = folders.filter(({ stateId }) => workspaces.directory(stateId))
  expect(kept).toHaveLength(folders.length - 1)
  await Promise.all(kept.map(({ stateId }) => workspaces.close(stateId)))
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

it('protects what an earlier freeze held, and refuses retired cases that come back as copies', async () => {
  const datasets = await frozen()
  const { admit, cases, experiments, partitions, freezeId } = datasets
  const opened = partitions.freeze(
    { sort: 'development', trim: 'development', join: 'development' },
    'owner'
  )
  await runAll(datasets, opened.freezeId, 'search')
  expect(() => experiments.register(freezeId, 'shortlist', ['candidate-a'])).toThrow(
    'freeze_superseded'
  )

  const retired = await open()
  const seen = retired.admit(smallCase('sort', 'defect', 7))
  retired.cases.reportExposure(seen, 'owner', 'It was in a prompt.')
  retired.cases.withdraw(seen, 'owner', 'Start over.')
  retired.admit(smallCase('sort', 'defect', 7))
  expect(() => retired.partitions.freeze({ sort: 'holdout' }, 'owner')).toThrow('case_retired')

  const listed = cases.list().find(({ facts }) => facts.family === 'sum')
  admit(smallCase('unrelated', 'defect', 90), listed?.caseKey)
  const renamedFamily = smallCase('sum', listed?.facts.label ?? 'defect', 3)
  admit({ ...renamedFamily, facts: { ...renamedFamily.facts, family: 'total' } })
  expect(() => partitions.freeze({ total: 'holdout' }, 'owner')).toThrow(
    'duplicate_across_partitions'
  )
})

it('redacts text that only an earlier revision holds, and refuses what would make one unreadable', async () => {
  const { admit, cases } = await open()
  const caseKey = admit(smallCase('acme', 'defect', 3))
  admit(smallCase('sum', 'defect', 4), caseKey)
  expect(() => cases.redact(caseKey, ['acme'], 'owner', 'A customer.')).toThrow(
    'redaction_breaks_case'
  )
  expect(cases.get(caseKey, 1).body).not.toBeNull()
  cases.redact(caseKey, ['returns 3'], 'owner', 'A customer.')
  expect(cases.get(caseKey, 1).body).toBeNull()
  expect(cases.get(caseKey)).toMatchObject({ revision: 3, status: 'draft' })
  expect(() => cases.redact(caseKey, ['returns 3'], 'owner', 'Again.')).toThrow('nothing_to_redact')
})

it('tells a participant no commit, and keeps private work, labels and results out of its reach in the database', async () => {
  const datasets = await frozen()
  const { admit, db, experiments, partitions, freezeId } = datasets
  await runAll(datasets, freezeId, 'shortlist')
  const readable = [
    'dataset_cases',
    'dataset_case_checks',
    'dataset_case_events',
    'dataset_freezes',
    'dataset_results'
  ]
    .flatMap((table) => db.db.prepare(`SELECT * FROM ${table}`).all())
    .flatMap((row) => Object.values(row).map(String))
    .filter((value) => !value.startsWith('{"kind":"sealed"'))
    .join('\n')
  expect(readable).toContain('candidate-a')
  expect(readable).not.toMatch(/returns 7|rebuilt|defect|control|sort|passed|failed|families/)

  const real = smallCase('real', 'defect')
  const commit = 'c'.repeat(40)
  const base = { kind: 'repository', repoId: 'repo', commit, tree: commit } as const
  admit({ ...real, participant: { ...real.participant, base } })
  const { freezeId: newer } = partitions.freeze({ real: 'development' }, 'owner')
  const { experimentId } = experiments.register(newer, 'search', ['candidate-a'])
  const [task] = experiments.tasks(experimentId)
  expect(task).toMatchObject({ requirements: 'real() returns 1.' })
  expect(JSON.stringify(task)).not.toContain(commit)
})
