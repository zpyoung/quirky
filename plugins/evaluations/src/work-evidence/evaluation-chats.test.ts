import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { workChat } from '@quirky/plugin-sdk/work-evidence-fixtures'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { openDatasetFixture, smallCase } from '../contracts/dataset-fixture'
import { DeliveryOutcomeFixture } from '../contracts/delivery-outcome-fixture'
import { WorkEvidenceHostFixture } from '../contracts/work-evidence-host-fixture'
import { EvaluationWorkspaces } from '../dataset/evaluation-workspaces'
import { EvaluatorVault } from '../dataset/evaluator-vault'
import { deleteUnreadableCases } from '../dataset/unreadable-case-deletion'
import { readWork } from './work-evidence-commands'

let outcomes: DeliveryOutcomeFixture
let host: WorkEvidenceHostFixture
let directory: string

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'evaluation-chats-'))
  outcomes = new DeliveryOutcomeFixture()
  host = new WorkEvidenceHostFixture(outcomes.db, outcomes.project)
  host.store.follow(true)
})
afterEach(() => {
  outcomes.close()
  rmSync(directory, { recursive: true, force: true })
})

/** A folder that the host made for one review or attempt of another project. */
async function openFolder() {
  const { db } = outcomes
  const { repositories } = await openDatasetFixture(db)
  const workspaces = new EvaluationWorkspaces(db, 'project:elsewhere', repositories, {
    create: async () => ({ path: directory, hostWorkspaceId: 'folder-review' })
  })
  return workspaces.openForParticipant(smallCase('sum', 'defect').participant)
}
const chatIn = (sessionId: string, workspaceId: string) =>
  workChat(sessionId, { run: { workspaceId } })
const counted = () => {
  const { tasks, apart } = readWork(outcomes.db, outcomes.project)
  return { tasks: tasks.length, apart: apart.chats }
}

it('counts no chat in a folder of an experiment, wherever that folder is opened', async () => {
  const { path } = await openFolder()
  host.put(
    chatIn('added', `worktree:repo-2::${path}`),
    chatIn('beside', `worktree:repo-3::${directory}-notes`),
    chatIn('plain', 'folder:of-a-person')
  )
  await host.import()
  expect(counted()).toEqual({ tasks: 2, apart: 1 })

  // What was started from it belongs to the experiment too, wherever it ran.
  const elsewhere = { workspaceId: 'folder:of-a-person' }
  host.put(
    workChat('fresh', { run: { ...elsewhere, startedFreshFrom: 'added' } }),
    workChat('asked', { run: { ...elsewhere, askedBy: 'fresh' } }),
    workChat('specialist', { run: { ...elsewhere, delegatedBy: 'fresh' } })
  )
  await host.import()
  expect(counted()).toEqual({ tasks: 2, apart: 3 })
})

it('still knows a reviewer’s chat after its comparison was deleted with the lost key', async () => {
  const { id } = await openFolder()
  const { db } = outcomes
  db.db
    .prepare(
      `INSERT INTO reviewer_reviews(project_key, review_id, position, experiment_id, task_id,
         arm_id, repeat, state, workspace_id, host_workspace_id, session_id)
       VALUES ('project:elsewhere', 'review', 0, 'experiment', 'task', 'a', 0, 'completed', ?,
         'folder-review', 'reviewer')`
    )
    .run(id)
  host.put(chatIn('reviewer', 'folder:folder-review'))
  await host.import()
  expect(counted()).toEqual({ tasks: 0, apart: 1 })

  expect(deleteUnreadableCases(db, await EvaluatorVault.open(undefined, true))).toEqual([id])
  expect(db.db.prepare('SELECT * FROM reviewer_reviews').all()).toEqual([])
  expect(counted()).toEqual({ tasks: 0, apart: 1 })
})

it('reads no new work while observation is paused, and still hears what was deleted', async () => {
  const [first, second] = [chatIn('first', 'worktree:repo::/a'), chatIn('second', 'folder:b')]
  host.put(first)
  await host.import()
  outcomes.observations.setObserving(outcomes.project, false)
  host.put(second)
  expect(await host.import()).toBe('paused')
  expect(host.reads).toEqual([first.id])
  host.records.delete(first.id)
  await host.import()
  expect(counted()).toEqual({ tasks: 0, apart: 0 })
  const asked = host.holdings.length
  expect(await host.import()).toBe('paused')
  expect(host.holdings).toHaveLength(asked)

  outcomes.observations.setObserving(outcomes.project, true)
  await host.import()
  expect(counted()).toEqual({ tasks: 1, apart: 0 })
})

it('says it read everything only after a pass that could read', async () => {
  const { observations, project } = outcomes
  const [first, second] = [chatIn('first', 'worktree:repo::/a'), chatIn('second', 'folder:b')]
  const source = () => host.store.importState()
  host.put(first, second)
  observations.setObserving(project, false)
  expect(await host.import()).toBe('paused')
  expect(source()).toMatchObject({ state: 'ok', checkedAt: host.now, completedAt: null })

  observations.setObserving(project, true)
  // A newer host can say something that this version doesn't know.
  Object.assign(second, { source: 'something-new' })
  expect(await host.import()).toBe('complete')
  const read = { completedAt: host.now, unreadable: 1 }
  expect(source()).toMatchObject(read)

  observations.setObserving(project, false)
  host.now += 60_000
  expect(await host.import()).toBe('paused')
  expect(source()).toMatchObject({ ...read, checkedAt: host.now })

  observations.setObserving(project, true)
  host.store.follow(false)
  expect(await host.import()).toBe('nothing')
  expect(source()).toMatchObject(read)
})
