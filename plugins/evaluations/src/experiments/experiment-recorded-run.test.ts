import { rm } from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { decisionReason } from '../evidence/evidence-records'
import { readableRecords } from '../records/readable-records.fixture'
import { loadFrontier } from '../search/frontier-store'
import { EvaluationsDb } from '../store/evaluations-db'
import { attemptPlan, closeFolder, openFolderCount, openFolders } from './attempt-folders'
import { loadRecorded, saveRecorded, type AttemptStatement } from './attempt-recording'
import { fixturePlan } from './experiment-fixtures'
import { experimentResults, repairResults, storedVerdicts } from './experiment-results'
import { cancelExperiment, openExperiment } from './experiment-runner'
import { openRecordedFixture, type RecordedFixture } from './recorded-experiment.fixture'

afterEach(() => vi.restoreAllMocks())

function decided({ store }: RecordedFixture, id: string) {
  const plan = attemptPlan(store, id)
  return plan && experimentResults(plan.run, plan.stored)
}

/** Makes every attempt. `answer` is what the function returns afterwards; 1 is right. */
async function makeAll(
  fixture: RecordedFixture,
  id: string,
  attempt: (arm: string) => { answer: number } & Partial<AttemptStatement>
) {
  for (;;) {
    const folders = await fixture.open(id)
    if (folders.length === 0) {
      return
    }
    for (const folder of folders) {
      const { answer, ...said } = attempt(folder.arm)
      await fixture.solve(folder, answer)
      await fixture.take(folder, said)
    }
  }
}

/** The first pass runs the tests and reads the attempts, and the second one the results. */
async function finish(fixture: RecordedFixture, id: string) {
  await fixture.advance(id)
  await fixture.advance(id)
  return decided(fixture, id)
}

function scoreWhatIsThere({ store }: RecordedFixture, id: string) {
  const { value, revision } = loadRecorded(store, id)
  saveRecorded(store, id, revision, { ...value, scoresWhatIsThere: true })
}

it('runs a plan only where its results are of the kind that it says', () => {
  const db = new EvaluationsDb(null)
  const open = (plan: 'measured' | 'simulated', nature: 'measured' | 'simulated') =>
    openExperiment(
      readableRecords(db),
      { nature, enforcesLimits: true },
      { projectKey: 'folder:/work', operationId: plan, draft: fixturePlan({ nature: plan }) },
      1
    )
  const refused = (plan: string) => ({
    ok: false,
    reasons: [decisionReason('nature_mismatch', plan)]
  })
  expect(open('measured', 'simulated')).toEqual(refused('measured'))
  expect(open('simulated', 'measured')).toEqual(refused('simulated'))
  expect(open('measured', 'measured')).toMatchObject({ ok: true })
  db.close()
})

it('goes from folders to a verdict with its reasons, and keeps the entered costs apart', async () => {
  const fixture = await openRecordedFixture(['alpha', 'beta'])
  const id = fixture.approved({ minimumEvidence: { units: 2, maximumOmittedShare: 0 } })
  await makeAll(fixture, id, (arm) => ({ answer: arm === 'shorter' ? 1 : 5 }))
  const results = await finish(fixture, id)
  expect(results).toMatchObject({ unscored: 0 })
  expect(results?.candidates[0]).toMatchObject({
    armId: 'shorter',
    // Two families can't prove an improvement, however large it looks.
    outcome: 'inconclusive',
    coverage: { units: 2, plannedPairs: 4, omittedPairs: 0 }
  })
  expect(results?.candidates[0].metrics[0]).toMatchObject({
    baseline: { value: 0 },
    candidate: { value: 1 }
  })
  expect(results?.candidates[0].metrics[1]).toMatchObject({
    baseline: { value: 250_000 },
    candidate: { value: 250_000 }
  })
  const plan = attemptPlan(fixture.store, id)
  const { records, projectKey } = fixture.store
  expect(plan?.stored.isOpen).toBe(false)
  expect(loadRecorded(fixture.store, id).isOpen).toBe(false)
  const [verdict] = storedVerdicts(records, projectKey, plan?.run.frozen.digest ?? '')
  expect(verdict).toMatchObject({ nature: 'measured', origin: 'recorded' })
  expect(records.openStates(projectKey, 'frontier')).toHaveLength(1)
})

it('still settles an experiment when the comparison it would join was damaged', async () => {
  const fixture = await openRecordedFixture(['alpha', 'beta'])
  const { records, projectKey } = fixture.store
  const settled = async (name: string) => {
    const id = fixture.approved({ candidates: [{ id: name, name, setup: name }] })
    await makeAll(fixture, id, () => ({ answer: 1 }))
    return finish(fixture, id)
  }
  await settled('first')
  fixture.db.db.exec("DELETE FROM evaluation_documents WHERE kind = 'frontier'")
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  expect((await settled('second'))?.candidates).toHaveLength(1)
  expect(records.openStates(projectKey, 'experiment')).toEqual([])
  expect(logged.mock.calls.flat()).toContain('frontier_changed_in_store')
}, 60_000)

it('keeps an earlier result in the trade-offs when a later experiment ends with nothing', async () => {
  const fixture = await openRecordedFixture(['alpha', 'beta'])
  const { records, projectKey } = fixture.store
  const first = fixture.approved()
  await makeAll(fixture, first, () => ({ answer: 1 }))
  await finish(fixture, first)
  const [key] = records.openStates(projectKey, 'frontier')
  const before = loadFrontier(records, key)

  const second = fixture.approved({ seed: 'again' })
  cancelExperiment(
    records,
    { projectKey, kind: 'experiment', stateId: second },
    decisionReason('experiment_cancelled'),
    Date.now()
  )
  const results = await finish(fixture, second)
  expect(results?.candidates[0]).toMatchObject({
    outcome: 'inconclusive',
    coverage: { completePairs: 0 }
  })
  expect(before?.record.entries).toHaveLength(2)
  expect(loadFrontier(records, key)).toEqual(before)
})

it('scores nothing while attempts are missing or a folder is open, unless the person won’t wait', async () => {
  const fixture = await openRecordedFixture()
  const { store, experiments, solve, take, approved, open, advance } = fixture
  const id = approved()
  const [first, second, ...rest] = await open(id)
  for (const folder of [first, second]) {
    await solve(folder, 1)
    await take(folder)
  }
  await Promise.all(rest.map(({ workspaceId }) => closeFolder(store, workspaceId)))
  const tested = () => experiments.evaluatorResults(experiments.list()[0].experimentId).length
  await advance(id)
  await advance(id)
  expect(tested()).toBe(0)
  expect(attemptPlan(store, id)?.ledger.startedAt).toBeNull()

  expect(await open(id)).toHaveLength(2)
  scoreWhatIsThere(fixture, id)
  await advance(id)
  expect(tested()).toBe(0)
  await Promise.all(
    openFolders(store, id).map(({ workspaceId }) => closeFolder(store, workspaceId))
  )
  const results = await finish(fixture, id)
  expect(tested()).toBe(2)
  expect(results?.candidates[0].leftOut).toEqual([{ code: 'recording_missing', count: 2 }])
  expect(results?.arms.map(({ scored, missing }) => scored + missing)).toEqual([2, 2])
})

it('decides the same after a restart between any two steps', async () => {
  const fixture = await openRecordedFixture()
  const { records } = fixture.store
  const id = fixture.approved()
  await makeAll(fixture, id, () => ({ answer: 1 }))
  const save = records.saveState.bind(records)
  let left = 0
  vi.spyOn(records, 'saveState').mockImplementation((...args) => {
    if (left === 0) {
      throw new Error('worker_stopped')
    }
    left -= 1
    save(...args)
  })
  let stops = 0
  while (attemptPlan(fixture.store, id)?.stored.isOpen && stops < 60) {
    left = 2
    await fixture.advance(id).catch(() => (stops += 1))
  }
  vi.restoreAllMocks()
  await fixture.advance(id)
  expect(stops).toBeGreaterThan(3)
  const results = decided(fixture, id)
  expect(results?.arms).toMatchObject([
    { planned: 2, scored: 2, missing: 0 },
    { planned: 2, scored: 2, missing: 0 }
  ])
  expect(results?.candidates[0].leftOut).toEqual([])
})

it('leaves out an attempt that had an old session, another setup or no known cost', async () => {
  const cases: [Partial<AttemptStatement>, string][] = [
    [{ isNewSession: false }, 'session_shared'],
    [{ environment: null }, 'environment_unrecorded'],
    [{ providers: 'Model 6' }, 'providers_drifted'],
    [{ spend: null }, 'cost_unknown']
  ]
  for (const [said, code] of cases) {
    const fixture = await openRecordedFixture()
    const id = fixture.approved()
    await makeAll(fixture, id, (arm) => ({ answer: 1, ...(arm === 'shorter' ? said : {}) }))
    const [candidate] = (await finish(fixture, id))?.candidates ?? []
    expect(candidate).toMatchObject({ outcome: 'inconclusive', leftOut: [{ code, count: 2 }] })
  }
}, 60_000)

it.each<[string, Partial<AttemptStatement>]>([
  ['ran out of time', { ended: 'timed-out' }],
  ['took longer than the plan allows', { durationMs: 600_001 }],
  ['cost more than the plan allows', { spend: { currency: 'USD', micros: 5_000_001 } }]
])('counts an attempt that %s as a failure of its setup', async (_what, said) => {
  const fixture = await openRecordedFixture()
  const id = fixture.approved()
  await makeAll(fixture, id, (arm) => ({ answer: 1, ...(arm === 'shorter' ? said : {}) }))
  const results = await finish(fixture, id)
  expect(results?.arms[1]).toMatchObject({ overLimit: 2, unscored: 0 })
  expect(results?.candidates[0].metrics[0].candidate.value).toBe(0)
  expect(results?.candidates[0].unmet).toEqual([])
})

const way = (id: string, strategy: string) => ({ id, name: id, setup: `Repair: ${id}.`, strategy })

it('adds up the repairs that a person reported, and leaves out attempts without a report', async () => {
  const fixture = await openRecordedFixture()
  const { store } = fixture
  const id = fixture.approved({
    baseline: way('stay', 'persistent'),
    candidates: [way('restart', 'fresh')],
    maximumRepairs: 5
  })
  await makeAll(fixture, id, (arm) => ({
    answer: arm === 'restart' ? 1 : 5,
    repair: arm === 'restart' ? { failedChecks: 2, resetSteps: [1] } : null
  }))
  await finish(fixture, id)
  const plan = attemptPlan(store, id)
  expect(plan && repairResults(store, id, plan.run, plan.stored)).toEqual([
    { armId: 'stay', solvedAlone: 0, reported: 0, failedChecks: 0, resets: 0 },
    // Without a report the baseline isn't known to have failed, so nothing was solved alone.
    { armId: 'restart', solvedAlone: 0, reported: 2, failedChecks: 4, resets: 2 }
  ])
})

it('credits no setup with a case that it solved too late or with an old session', async () => {
  const solvedAlone = async (said: Partial<AttemptStatement>) => {
    const fixture = await openRecordedFixture()
    const { store } = fixture
    const id = fixture.approved({
      baseline: way('stay', 'persistent'),
      candidates: [way('restart', 'fresh')],
      maximumRepairs: 5
    })
    const repair = { failedChecks: 2, resetSteps: [] }
    await makeAll(fixture, id, (arm) =>
      arm === 'restart' ? { answer: 1, repair, ...said } : { answer: 5, repair }
    )
    await finish(fixture, id)
    const plan = attemptPlan(store, id)
    return plan && repairResults(store, id, plan.run, plan.stored)[1].solvedAlone
  }
  expect(await solvedAlone({})).toBe(2)
  expect(await solvedAlone({ ended: 'timed-out' })).toBe(0)
  expect(await solvedAlone({ isNewSession: false })).toBe(0)
}, 60_000)

it('rejects a candidate that breaks a clean control, however little it costs', async () => {
  const fixture = await openRecordedFixture()
  const id = fixture.approved()
  await makeAll(fixture, id, (arm) => ({
    answer: arm === 'shorter' ? 5 : 1,
    spend: { currency: 'USD', micros: arm === 'shorter' ? 1 : 900_000 }
  }))
  const [candidate] = (await finish(fixture, id))?.candidates ?? []
  expect(candidate.outcome).toBe('rejected')
  expect(candidate.reasons[0]).toEqual({
    code: 'constraint_failed',
    subject: 'clean-controls-pass'
  })
})

it('ends with what it has when a case is erased, and never as a failure of a candidate', async () => {
  const fixture = await openRecordedFixture(['alpha', 'beta'])
  const id = fixture.approved()
  await makeAll(fixture, id, () => ({ answer: 1 }))
  const { cases, store } = fixture
  cases.withdraw(cases.list()[0].caseKey, 'owner', 'Holds a secret.')
  scoreWhatIsThere(fixture, id)
  const results = await finish(fixture, id)
  expect(attemptPlan(store, id)?.stored.isOpen).toBe(false)
  expect(results?.candidates[0]).toMatchObject({ outcome: 'inconclusive' })
  expect(results?.arms.every(({ scored }) => scored === 0)).toBe(true)
})

it('goes on without an attempt whose folder is gone, once the person won’t wait for it', async () => {
  const fixture = await openRecordedFixture()
  const { store, approved, open, solve, take } = fixture
  const id = approved()
  const [gone, ...others] = await open(id)
  for (const folder of others) {
    await solve(folder, 1)
    await take(folder)
  }
  await rm(gone.path ?? '', { recursive: true })
  scoreWhatIsThere(fixture, id)
  const results = await finish(fixture, id)
  expect(openFolders(store, id)).toEqual([])
  expect(results?.candidates[0].leftOut).toEqual([{ code: 'recording_missing', count: 1 }])
})

it('keeps the folders of a cancelled experiment, because they can hold work', async () => {
  const fixture = await openRecordedFixture()
  const { store, approved, open, take, advance } = fixture
  const id = approved()
  const folders = await open(id)
  const key = { projectKey: store.projectKey, kind: 'experiment', stateId: id }
  cancelExperiment(store.records, key, decisionReason('experiment_cancelled'), Date.now())
  await advance(id)
  expect(attemptPlan(store, id)?.stored.isOpen).toBe(false)
  expect(openFolders(store, id).map(({ path }) => path)).toEqual(folders.map(({ path }) => path))
  await expect(take(folders[0])).rejects.toThrow('experiment_ended')
  await Promise.all(folders.map(({ workspaceId }) => closeFolder(store, workspaceId)))
})

it('deletes a folder that a crash left half made while its experiment was cancelled', async () => {
  const fixture = await openRecordedFixture()
  const { store, workspaces, experiments, approved, open, advance } = fixture
  const id = approved()
  const openWorkspace = experiments.openWorkspace.bind(experiments)
  vi.spyOn(experiments, 'openWorkspace').mockImplementationOnce(async (...args) => {
    await openWorkspace(...args)
    const key = { projectKey: store.projectKey, kind: 'experiment', stateId: id }
    cancelExperiment(store.records, key, decisionReason('experiment_cancelled'), Date.now())
    await advance(id)
    throw new Error('worker_stopped')
  })
  vi.spyOn(workspaces, 'close').mockRejectedValueOnce(new Error('worker_stopped'))
  await expect(open(id)).rejects.toThrow('worker_stopped')
  expect(openFolders(store, id)).toMatchObject([{ phase: 'opening' }])
  expect(loadRecorded(store, id).isOpen).toBe(true)

  await advance(id)
  expect(openFolderCount(store)).toBe(0)
  expect(loadRecorded(store, id).isOpen).toBe(false)
})
