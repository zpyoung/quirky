import { afterEach, beforeEach, expect, it } from 'vitest'
import { WorkstreamLifecycle } from '../domain/workstream-lifecycle'
import {
  listWorkstreamSummaries,
  resolveWorkstreamCapture
} from '../providers/workstream-directory'
import { recordResourceChange } from '../providers/linked-resource-changes'
import { WorkstreamsDb } from '../store/workstreams-db'

const PROJECT = 'project:one'
let db: WorkstreamsDb
beforeEach(() => {
  db = new WorkstreamsDb(':memory:')
})
afterEach(() => db.close())

it('names shared Workstreams for another plugin and never an internal or sibling one', async () => {
  let now = 1_800_000_000_000
  const lifecycle = new WorkstreamLifecycle(db, {}, () => (now += 1000))
  const create = async (name: string, projectKey = PROJECT) => {
    const made = await lifecycle.create({ operationId: name, projectKey, name })
    if (made.status !== 'created') {
      throw new Error(made.reason)
    }
    return made.workstream.id
  }
  const oldest = await create('Checkout cutover')
  const closed = await create('Old rollout')
  const newest = await create('Runner costs')
  const sibling = await create('Unannounced', 'project:two')
  const restricted = lifecycle.createRestrictedScope({
    operationId: 'restricted',
    projectKey: PROJECT,
    workspaceId: 'restricted-work',
    hostId: 'local',
    workspaceLabel: 'One run',
    goal: 'One task',
    workerLimit: 1
  })
  if (restricted.status !== 'created') {
    throw new Error(restricted.reason)
  }
  const hidden = restricted.workstream.id
  const list = (input: object) => listWorkstreamSummaries(db, PROJECT, input)
  const ids = (input: object) => list(input).items.map(({ id }) => id)

  const first = list({ limit: 2 })
  expect(first.items.map(({ name }) => name)).toEqual(['Runner costs', 'Old rollout'])
  const record = db.getWorkstream(PROJECT, closed)!
  expect(
    db.updateWorkstreamCas(
      { ...record, status: 'archived', revision: record.revision + 1 },
      record.revision
    )
  ).toBe(true)
  // The last one of the first page was archived meanwhile, and the next page still follows it.
  expect(list({ limit: 2, cursor: first.nextCursor })).toMatchObject({
    items: [{ id: oldest, status: 'active' }],
    nextCursor: null
  })
  expect(ids({})).toEqual([newest, oldest])

  expect(ids({ ids: [closed, hidden, sibling, 'ws_gone', oldest] })).toEqual([closed, oldest])
  expect(Object.keys(list({ ids: [closed] }).items[0]!).toSorted()).toEqual([
    'hostId',
    'id',
    'name',
    'status',
    'updatedAt'
  ])
  const resolved = (id: string) =>
    resolveWorkstreamCapture(db, PROJECT, { type: 'workstream', id }).state
  expect([closed, hidden, sibling].map(resolved)).toEqual(['found', 'missing', 'missing'])
})

it('notes a changed resource once in each open Workstream and leaves its work alone', async () => {
  const lifecycle = new WorkstreamLifecycle(db, {}, () => 1_800_000_000_000)
  const create = async (name: string, projectKey = PROJECT) => {
    const made = await lifecycle.create({ operationId: name, projectKey, name })
    if (made.status !== 'created') {
      throw new Error(made.reason)
    }
    return made.workstream.id
  }
  const open = await create('Checkout cutover')
  const closed = await create('Old rollout')
  const sibling = await create('Unannounced', 'project:two')
  const old = db.getWorkstream(PROJECT, closed)!
  db.updateWorkstreamCas({ ...old, status: 'archived', revision: old.revision + 1 }, old.revision)
  const before = db.getWorkstream(PROJECT, open)!
  const change = {
    noticeId: '1/superseded//4',
    workstreamIds: [open, closed, sibling, 'ws_gone'],
    resource: { id: 'res_1', name: 'Use SQLite' },
    change: 'superseded',
    reason: null,
    bindingRevision: 1,
    sourceRevision: '3',
    observedRevision: '4'
  }
  expect(recordResourceChange(db, PROJECT, change)).toEqual({ recorded: 1 })
  expect(recordResourceChange(db, PROJECT, change)).toEqual({ recorded: 0 })
  const { activity, ...after } = db.getWorkstream(PROJECT, open)!
  const { activity: earlier, ...unchanged } = before
  expect(after).toEqual(unchanged)
  expect(activity.slice(earlier.length)).toMatchObject([
    {
      actor: 'quirky.project-resources',
      summary: 'A linked resource was superseded: Use SQLite',
      payload: { resourceChange: { sourceRevision: '3', observedRevision: '4' } }
    }
  ])
  // Someone who read the Workstream before the note saves over it.
  expect(
    db.updateWorkstreamCas({ ...before, revision: before.revision + 1 }, before.revision)
  ).toBe(true)
  expect(db.getWorkstream(PROJECT, open)!.activity).toEqual(activity)
  expect(recordResourceChange(db, PROJECT, { ...change, noticeId: '1/missing//' }).recorded).toBe(1)
  expect(db.getWorkstream('project:two', sibling)!.activity).not.toContainEqual(
    expect.objectContaining({ actor: 'quirky.project-resources' })
  )
})
