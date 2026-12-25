import { expect, it } from 'vitest'
import { openDatasetFixture } from '../contracts/dataset-fixture'
import { recordedStore } from '../experiments/attempt-recording'
import { experimentResults } from '../experiments/experiment-results'
import { EXPERIMENT, openRun } from '../experiments/experiment-run'
import { addSampleExperiment } from './recorded-attempts-sample'

const owner = { kind: 'user' as const, id: 'owner' }

it('shows a cheaper change that breaks a check, one that changes nothing, a better one and a small sample', async () => {
  const store = recordedStore(await openDatasetFixture())
  const { records, projectKey } = store
  const stateId = addSampleExperiment(store, owner, 1000)
  expect(addSampleExperiment(store, owner, 2000)).toBe(stateId)

  const opened = openRun(records, { projectKey, kind: EXPERIMENT, stateId })
  const results = opened && experimentResults(opened.run, opened.stored)
  const decided = results?.candidates.map(({ armId, outcome, reasons }) => [
    armId,
    outcome,
    reasons[0].code
  ])
  expect(decided).toEqual([
    ['cheaper', 'rejected', 'constraint_failed'],
    ['same', 'rejected', 'no_improvement'],
    ['better', 'eligible', 'primary_better'],
    ['few', 'inconclusive', 'too_few_units']
  ])
  expect(results?.arms.find(({ armId }) => armId === 'better')).toMatchObject({ overLimit: 1 })
  // Nothing simulated may ever be read as evidence.
  for (const { reasons } of results?.candidates ?? []) {
    expect(reasons.map(({ code }) => code)).toContain('simulated_evidence')
  }
  expect(records.openStates(projectKey, 'frontier')).toEqual([])
}, 60_000)
