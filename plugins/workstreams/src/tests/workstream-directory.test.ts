import { afterEach, expect, it } from 'vitest'
import { WorkstreamLifecycle } from '../domain/workstream-lifecycle'
import {
  listWorkstreamSummaries,
  resolveWorkstreamCapture
} from '../providers/workstream-directory'
import { WorkstreamsDb } from '../store/workstreams-db'

const PROJECT = 'project:one'
const db = new WorkstreamsDb(':memory:')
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
