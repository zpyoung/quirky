import { existsSync } from 'node:fs'
import { afterEach, expect, it, onTestFinished } from 'vitest'
import { openDatasetFixture } from '../contracts/dataset-fixture'
import { ATTEMPT_FOLDER } from '../experiments/attempt-folder-record'
import { openRecords } from '../records/sealed-records'
import { STALE_COMPLETION } from '../seeds/stale-completion'
import {
  changeDatasets,
  resetDatasets,
  type DatasetContext,
  type WithProjectDb
} from './dataset-commands'

const projectKey = 'project:shop'
const caller = (kind: 'desktop' | 'paired-device') =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: public cases that are files need no other host capability.
  ({
    invocation: { kind, subject: 'owner', projectKeys: [projectKey] }
  }) as unknown as DatasetContext

afterEach(resetDatasets)

it('keeps attempt folders over a restart, and deletes those of a case its owner erases', async () => {
  const datasets = await openDatasetFixture()
  const { cases, db, experiments, partitions, vault } = datasets
  onTestFinished(() => db.close())
  STALE_COMPLETION.forEach((seed) => datasets.admit(seed))
  const families = cases.list().map(({ facts }) => [facts.family, 'development'] as const)
  const { freezeId } = partitions.freeze(Object.fromEntries(families), 'owner')
  const { experimentId } = experiments.register(freezeId, 'search', ['candidate-a'])
  const records = openRecords(db, vault)
  const attempts = []
  for (const { taskId, caseKey, body } of experiments.evaluatorTasks(experimentId)) {
    const { id: stateId, path } = await experiments.openWorkspace(experimentId, taskId)
    const state = {
      experimentId: 'experiment_1',
      operationId: `operation-${stateId}`,
      taskId,
      arm: 'candidate-a',
      repeat: 1,
      phase: 'open'
    }
    const key = { projectKey, kind: ATTEMPT_FOLDER, stateId }
    records.openState(key, { documentDigest: null, state, at: 1 })
    attempts.push({ caseKey, path, requirements: body?.participant.requirements ?? '' })
  }
  const [withdrawn, redacted] = attempts
  const kept = () => [withdrawn, redacted].map(({ path }) => existsSync(path))
  const act = (kind: 'desktop' | 'paired-device', input: object) => {
    const withProjectDb: WithProjectDb = async (_projectKey, work) => work(db)
    return changeDatasets(caller(kind), { projectKey, note: 'Asked to.', ...input }, withProjectDb)
  }

  resetDatasets()
  const withdraw = { action: 'withdraw', caseKey: withdrawn.caseKey }
  await expect(act('paired-device', withdraw)).rejects.toThrow('scope_denied')
  expect(kept()).toEqual([true, true])
  expect(await act('desktop', withdraw)).toEqual({ ok: true })
  expect(kept()).toEqual([false, true])
  const texts = [redacted.requirements.slice(0, 12)]
  await act('desktop', { action: 'redact', caseKey: redacted.caseKey, texts })
  expect(kept()).toEqual([false, false])
})
