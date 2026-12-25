import { tmpdir } from 'node:os'
import type { Context } from '@quirky/plugin-sdk'
import { expect, it, onTestFinished } from 'vitest'
import { z } from 'zod'
import type { WithProjectDb } from '../dataset/dataset-commands'
import { ATTEMPT_FOLDER } from './attempt-folder-record'
import { closeFolder, openFolders } from './attempt-folders'
import { changeExperiments, readExperiments } from './experiment-commands'
import { openRecordedFixture } from './recorded-experiment.fixture'

const list = z.object({
  experiments: z.array(z.object({ experimentId: z.string(), folders: z.number() }))
})

async function open(families?: string[]) {
  const fixture = await openRecordedFixture(families)
  const { store, db, secrets } = fixture
  const { projectKey } = store
  onTestFinished(async () => {
    for (const { workspaceId } of openFolders(store)) {
      await closeFolder(store, workspaceId)
    }
    db.close()
  })
  const withProjectDb: WithProjectDb = async (_projectKey, work) => work(db)
  const context =
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these commands use only the caller, the secret store and the profile folder.
    {
      invocation: { kind: 'desktop', subject: 'owner', projectKeys: [projectKey] },
      secrets,
      profile: { directory: async () => ({ path: tmpdir(), generation: 'current' }) }
    } as unknown as Context
  return {
    ...fixture,
    read: (input: object) => readExperiments(context, { projectKey, ...input }, withProjectDb),
    act: (input: object) => changeExperiments(context, { projectKey, ...input }, withProjectDb)
  }
}

it('removes a plan only while nobody approved it, also from a window that still offers that', async () => {
  const { act, add, approve, read } = await open()
  const [removed, experimentId] = [add(), add()]
  expect(await act({ action: 'remove', experimentId: removed })).toEqual({ experimentId: null })
  expect(await read({ view: 'experiment', experimentId: removed })).toMatchObject({
    problem: 'experiment_not_found'
  })

  approve(experimentId)
  expect(await act({ action: 'remove', experimentId })).toMatchObject({ problem: 'plan_changed' })
  expect(await read({ view: 'experiment', experimentId })).toMatchObject({
    experiment: { state: 'attempts' }
  })
  expect(await act({ action: 'cancel', experimentId })).toEqual({ experimentId })
  expect(await read({ view: 'experiment', experimentId })).toMatchObject({
    experiment: { state: 'cancelled' }
  })
})

it('offers no folder that a crash left half made, because the next pass deletes it', async () => {
  const { approved, open: openAll, read, store } = await open()
  const experimentId = approved()
  const [half, ...whole] = await openAll(experimentId)
  const key = {
    projectKey: store.projectKey,
    kind: ATTEMPT_FOLDER,
    stateId: half.workspaceId
  }
  const { workspaceId: _id, path: _path, ...folder } = half
  store.records.saveState(key, store.records.state(key)?.revision ?? 0, {
    state: { ...folder, phase: 'opening' },
    isOpen: true,
    at: Date.now()
  })
  const { folders } = z
    .object({ folders: z.array(z.object({ workspaceId: z.string() })) })
    .parse(await read({ view: 'folders', experimentId }))
  expect(folders.map(({ workspaceId }) => workspaceId)).toEqual(
    whole.map(({ workspaceId }) => workspaceId)
  )
})

it('always lists an experiment whose folders are open, however old it is', async () => {
  const { act, add, approved, open: openAll, read } = await open()
  const experimentId = approved()
  await openAll(experimentId)
  await act({ action: 'cancel', experimentId })
  for (let count = 0; count < 50; count += 1) {
    add()
  }
  const { experiments } = list.parse(await read({ view: 'list' }))
  expect(experiments).toHaveLength(50)
  expect(experiments[0]).toEqual({ experimentId, folders: 4 })
})

it('says that an experiment can’t go on once one of its cases is erased', async () => {
  const { approved, cases, read } = await open(['alpha', 'beta'])
  const experimentId = approved()
  expect(await read({ view: 'experiment', experimentId })).toMatchObject({
    experiment: { isUnreplayable: false }
  })
  cases.withdraw(cases.list()[0].caseKey, 'owner', 'Holds a secret.')
  expect(await read({ view: 'experiment', experimentId })).toMatchObject({
    experiment: { state: 'attempts', isUnreplayable: true }
  })
})
