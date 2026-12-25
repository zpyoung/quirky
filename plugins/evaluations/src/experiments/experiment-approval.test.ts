import { expect, it, vi } from 'vitest'
import { decisionReason } from '../evidence/evidence-records'
import { smallCase } from '../contracts/dataset-fixture'
import { attemptPlan } from './attempt-folders'
import { loadRecorded } from './attempt-recording'
import { approvePlan, previewPlan } from './experiment-approval'
import { openRecordedFixture, person } from './recorded-experiment.fixture'

const NOW = 5000

it('shows a plan without leaving anything behind, and approves only the one that was shown', async () => {
  const { add, store, experiments, partitions, admit } = await openRecordedFixture()
  const id = add()
  const { value } = loadRecorded(store, id)
  const shown = previewPlan(store, value, NOW)
  expect(shown.digest).toBe(previewPlan(store, value, NOW + 1).digest)
  expect(experiments.list()).toEqual([])
  expect(store.records.openStates(store.projectKey, 'experiment')).toEqual([])

  admit(smallCase('beta', 'defect'))
  partitions.freeze({ alpha: 'development', beta: 'development' }, 'owner')
  const approve = () => approvePlan(store, id, { shownDigest: shown.digest, by: person }, NOW)
  expect(approve).toThrow('plan_changed')
  expect(experiments.list()).toEqual([])
})

it('leaves neither the cases nor the experiment when it stops between the two', async () => {
  const { add, store, experiments, approve } = await openRecordedFixture()
  const id = add()
  const { digest } = previewPlan(store, loadRecorded(store, id).value, NOW)
  const stopped = vi.spyOn(store.records, 'openState').mockImplementation(() => {
    throw new Error('worker_stopped')
  })
  expect(() => approvePlan(store, id, { shownDigest: digest, by: person }, NOW)).toThrow(
    'worker_stopped'
  )
  stopped.mockRestore()
  expect(experiments.list()).toEqual([])
  expect(loadRecorded(store, id).value.approval).toBeNull()

  approve(id)
  const { approval } = loadRecorded(store, id).value
  // Pressed twice, or again after the answer was lost.
  approvePlan(store, id, { shownDigest: digest, by: person }, NOW + 1)
  expect(loadRecorded(store, id).value.approval).toEqual(approval)
  expect(experiments.list().map(({ experimentId }) => experimentId)).toEqual([
    approval?.datasetExperimentId
  ])
})

it('keeps the name of an issue out of the plan, which stays after its case is erased', async () => {
  const { approved, store } = await openRecordedFixture(['leaked-password'])
  const plan = attemptPlan(store, approved())?.run.frozen.plan
  expect(plan?.cases).toHaveLength(2)
  expect(new Set(plan?.cases.map(({ familyId }) => familyId)).size).toBe(1)
  expect(JSON.stringify(plan)).not.toContain('leaked-password')
})

it('refuses a plan with a reason, whatever the person approved', async () => {
  const { add, store, experiments } = await openRecordedFixture()
  const id = add({ minimumEvidence: { units: 1, maximumOmittedShare: 0 }, risk: 'high' })
  const { digest, reasons } = previewPlan(store, loadRecorded(store, id).value, NOW)
  expect(reasons).toEqual([decisionReason('no_matching_cases')])
  expect(() => approvePlan(store, id, { shownDigest: digest, by: person }, NOW)).toThrow(
    'plan_refused'
  )
  expect(experiments.list()).toEqual([])
})

it('lets validation cases compare one list of candidates only', async () => {
  const { add, approve, store } = await openRecordedFixture(['alpha'], 'validation')
  const search = add()
  expect(() => previewPlan(store, loadRecorded(store, search).value, NOW)).toThrow(
    'partition_empty'
  )
  approve(add({ purpose: 'shortlist' }))
  const other = { id: 'other', name: 'Other', setup: 'Use something else.' }
  const second = add({ purpose: 'shortlist', candidates: [other] })
  expect(() => previewPlan(store, loadRecorded(store, second).value, NOW)).toThrow(
    'shortlist_is_frozen'
  )
})
