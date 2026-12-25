import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EvaluationsDb } from '../store/evaluations-db'
import { RunObservations } from '../store/run-observations'
import { FixtureLoopHistory, REVISION } from './loop-scenario.fixture'
import { deleteLoops, StoredLoops } from './loop-store'
import { syncLoops } from './loop-sync'

// A folder workspace has loops too.
const PROJECT = 'folder:/work/notes'
const MINUTE = 60_000

let db: EvaluationsDb
let loops: StoredLoops
let host: FixtureLoopHistory
let clock: number

beforeEach(() => {
  db = new EvaluationsDb(null)
  loops = new StoredLoops(db, PROJECT)
  host = new FixtureLoopHistory()
  clock = 1_000_000
})
afterEach(() => {
  vi.restoreAllMocks()
  db.close()
})

const sync = (budgetMs = 20_000) =>
  syncLoops({
    loops,
    history: host,
    projectKey: PROJECT,
    now: () => clock,
    deadline: clock + budgetMs
  })
const kept = () =>
  loops
    .list()
    .map(({ loopId }) => loopId)
    .toSorted()

it('reads a folder’s loops once, and again only when they changed', async () => {
  host.add('a', { workspace: 'folder' })
  host.add('b', { state: 'open', outcome: null })
  await sync()
  expect(loops.get('a')?.summary).toMatchObject({
    workspace: 'folder',
    outcome: 'verified',
    attempts: { advanced: 2, crashed: 1 },
    questions: 2,
    answerWaitsMs: [60_000]
  })
  await sync()
  expect(host.reads).toEqual(['a', 'b'])

  host.add('a', { revision: 'r2', iterations: 4 })
  host.add('b', { revision: 'r2', state: 'open', outcome: null })
  await sync()
  expect(host.reads).toEqual(['a', 'b', 'a'])
  expect(loops.get('a')?.summary?.iterations).toBe(4)
  clock += 5 * MINUTE
  await sync()
  expect(host.reads).toEqual(['a', 'b', 'a', 'b'])
})

it('deletes a loop only when a list was read to its end without it', async () => {
  for (const id of ['a', 'b', 'c']) {
    host.add(id)
  }
  await sync()
  const completeAt = clock

  host.records.delete('c')
  host.pageSize = 1
  // the time runs out after the first page
  host.onPage = () => {
    clock += 15_000
  }
  await sync()
  expect(kept()).toEqual(['a', 'b', 'c'])
  expect(loops.sync()).toMatchObject({ completeAt, problem: null })

  host.onPage = () => {}
  await sync()
  expect(kept()).toEqual(['a', 'b'])
  expect(loops.sync()?.completeAt).toBe(clock)
})

it('starts the list again when the host no longer knows the place', async () => {
  host.pageSize = 1
  host.add('a')
  host.add('b')
  host.expired.add('1')
  await sync()
  expect(kept()).toEqual(['a', 'b'])
  expect(loops.sync()?.completeAt).toBe(clock)
})

it.each([
  'scope_denied',
  'project_unavailable',
  'loop_history_unavailable',
  'unsupported_contract'
])('keeps everything and says why when the host answers %s', async (failure) => {
  host.add('a')
  await sync()
  const completeAt = clock
  clock += MINUTE
  host.failure = failure
  await sync()
  expect(kept()).toEqual(['a'])
  expect(loops.sync()).toEqual({ checkedAt: clock, completeAt, waiting: 0, problem: failure })
})

it('keeps what it knew of a loop that can’t be read any more, and marks it', async () => {
  host.add('a')
  await sync()
  host.add('a', { revision: 'r2' })
  host.unreadable.add('a')
  await sync()
  expect(loops.get('a')).toMatchObject({ isUnreadable: true, summary: { revision: REVISION } })
  await sync()
  expect(host.reads).toHaveLength(2)

  host.unreadable.clear()
  clock += 60 * MINUTE
  await sync()
  expect(loops.get('a')).toMatchObject({ isUnreadable: false, summary: { revision: 'r2' } })
})

it('marks a record that it does not understand instead of guessing', async () => {
  host.add('a', { version: 2 })
  await sync()
  expect(loops.get('a')).toMatchObject({ isUnreadable: true, summary: null })
})

it('goes on where it stopped when the time runs out', async () => {
  for (const id of ['a', 'b', 'c']) {
    host.add(id)
  }
  host.onRead = () => {
    clock += 15_000
  }
  await sync()
  expect(kept()).toEqual(['a', 'b'])
  expect(loops.sync()?.waiting).toBe(1)
  await sync()
  expect(kept()).toEqual(['a', 'b', 'c'])
  expect(loops.sync()?.waiting).toBe(0)
})

it('writes nothing after a person deleted the stored runs, even in the middle of a read', async () => {
  host.add('a')
  host.add('b')
  host.onRead = () => {
    deleteLoops(db, PROJECT)
    new RunObservations(db).deleteProject(PROJECT)
    host.onRead = () => {}
  }
  await sync()
  expect(kept()).toEqual([])
  expect(loops.sync()).toBeNull()
  host.reads.length = 0
  await sync()
  expect(host.reads).toEqual([])
})

it('keeps the link that a person made when the loop is read again', async () => {
  host.add('a')
  await sync()
  loops.link('a', { issueKey: 'manual:SHOP-1', by: 'owner', at: clock, note: 'Its work.' })
  host.add('a', { revision: 'r2' })
  await sync()
  expect(loops.get('a')).toMatchObject({
    link: { issueKey: 'manual:SHOP-1' },
    summary: { revision: 'r2' }
  })
})
