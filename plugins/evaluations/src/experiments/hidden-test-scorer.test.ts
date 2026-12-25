import { expect, it, vi } from 'vitest'
import { smallCase } from '../contracts/dataset-fixture'
import { forgetRunningTests } from '../dataset/dataset-experiments'
import { EvaluationWorkspaces } from '../dataset/evaluation-workspaces'
import { attemptPlan } from './attempt-folders'
import { loadRecording } from './attempt-recording'
import {
  forgetTestPasses,
  hiddenTestScorer,
  runHiddenTestsOf,
  untestedAttempts
} from './hidden-test-scorer'
import { openRecordedFixture } from './recorded-experiment.fixture'
import { buildTrialSchedule } from './trial-schedule'

async function takeAll(answers: number[] = [1, 1, 1, 1]) {
  const fixture = await openRecordedFixture()
  const { store, approved, open, solve, take, experiments } = fixture
  const id = approved()
  for (const [index, folder] of (await open(id)).entries()) {
    await solve(folder, answers[index])
    await take(folder)
  }
  const plan = attemptPlan(store, id)
  if (!plan) {
    throw new Error('experiment_missing')
  }
  const [trial] = buildTrialSchedule(plan.run.frozen)
  const test = () => runHiddenTestsOf((work) => work(store), store.projectKey, id)
  const scorer = () =>
    hiddenTestScorer(store, plan, (ordinal) => loadRecording(store, id, ordinal), test)
  const results = () => experiments.evaluatorResults(plan.approval.datasetExperimentId)
  return { ...fixture, id, plan, trial, test, scorer, results }
}

it('has no result until the hidden tests have run, then what they found', async () => {
  const { scorer, test, trial, store, id } = await takeAll([5, 1, 1, 1])
  expect(await scorer().score(trial, '')).toBeNull()
  await test()
  expect(untestedAttempts(store, id)).toEqual([])
  expect(await scorer().score(trial, '')).toMatchObject({
    status: 'completed',
    measurements: { 'hidden-tests-passed': { value: 0, quality: 'reported' } }
  })
})

it('runs the tests of an attempt once, however many ask, also after a restart in the middle', async () => {
  const { test, workspaces, results } = await takeAll()
  const runs = vi.spyOn(workspaces, 'withEvaluatorDirectory')
  await Promise.all([test(), test()])
  expect(runs).toHaveBeenCalledTimes(4)

  const again = await takeAll()
  const first = again.test()
  forgetTestPasses()
  forgetRunningTests()
  await Promise.all([first, again.test()])
  expect(again.results()).toHaveLength(4)
  expect(results()).toHaveLength(4)
})

it('waits while someone works in a folder, also in another project', async () => {
  const { db, repositories, test, results } = await takeAll()
  const elsewhere = new EvaluationWorkspaces(db, 'project:other', repositories)
  const { id } = await elsewhere.openForParticipant(smallCase('beta', 'defect').participant)
  await test()
  expect(results()).toEqual([])
  await elsewhere.close(id)
  await test()
  expect(results()).toHaveLength(4)
})

it('counts tests that can’t run as no result, not as a failure', async () => {
  const { plan, trial, scorer, experiments } = await takeAll()
  vi.spyOn(experiments, 'evaluatorResults').mockReturnValue(
    experiments.get(plan.approval.datasetExperimentId).subjects.map((each) => ({
      taskId: trial.caseId,
      subject: each,
      attempt: 1,
      outcome: 'unavailable',
      failedChecks: [],
      note: null,
      at: 1,
      caseKey: null
    }))
  )
  const result = await scorer().score(trial, '')
  expect(result).toMatchObject({
    status: 'infrastructure-failed',
    measurements: { 'hidden-tests-passed': { value: null } },
    constraints: [{ id: 'clean-controls-pass', status: 'unknown' }]
  })
})
