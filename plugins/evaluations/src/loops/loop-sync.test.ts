import type { Context } from '@quirky/plugin-sdk'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EvaluationsDb } from '../store/evaluations-db'
import { RunObservations } from '../store/run-observations'
import { FixtureLoopHistory, hostLoop, REVISION } from './loop-scenario.fixture'
import { deleteLoops, StoredLoops } from './loop-store'
import { loopSteps, syncLoops } from './loop-sync'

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
  vi.useRealTimers()
  vi.restoreAllMocks()
  loopSteps.reset()
  db.close()
})

const sync = (projectKey = PROJECT, stored = loops, isAsked = false) =>
  syncLoops({
    loops: stored,
    history: host,
    projectKey,
    now: () => clock,
    deadline: clock + 20_000,
    isAsked
  })
const ask = () => sync(PROJECT, loops, true)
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

it('keeps who else worked, the critic, races and usage-limit waits', async () => {
  host.add('a', {
    roles: { worker: { agent: 'codex', model: null }, otherWorkers: true, judge: 'claude' },
    policy: {
      preset: 'until-done',
      sessionPolicy: 'fresh',
      handoff: null,
      advice: null,
      pacing: 'on-idle',
      asksBeforeNext: false,
      checkpointRecovery: null,
      limits: ['iterations', 'critic-reviews', 'races'],
      agents: {
        exploration: 'other-agents',
        takesTurns: false,
        critic: { agent: 'claude', model: 'opus' }
      },
      race: { workers: 2, waves: 1, onStall: true },
      asksBeforeReset: false,
      edited: false
    },
    races: [
      {
        at: 0,
        trigger: 'stall',
        purpose: 'apply',
        state: 'applied',
        workers: 2,
        appliedBy: 'automatic',
        cost: { micros: 100, quality: 'reported' },
        activeMs: 1000
      },
      {
        at: 0,
        trigger: 'person',
        purpose: 'compare',
        state: 'failed',
        workers: 1,
        appliedBy: null,
        cost: { micros: null, quality: 'unavailable' },
        activeMs: null
      }
    ],
    decisions: [
      { outcome: 'paused', reason: 'usage-limit' },
      { outcome: 'waiting', reason: 'limit-reset' },
      { outcome: 'waiting', reason: 'pacing' },
      { outcome: 'iterating', reason: null }
    ]
  })
  await sync()
  expect(loops.get('a')?.summary).toMatchObject({
    roles: { worker: { agent: 'codex', model: null }, otherWorkers: true, judge: 'claude' },
    policy: { agents: { critic: { agent: 'claude', model: 'opus' } }, race: { workers: 2 } },
    races: { total: 2, applied: 1, workersStarted: 3 },
    decisions: { usageLimitWaits: 2 },
    // the fixture attempts kept no waiting time, which stays unknown, never a zero
    attemptWaitingMs: { total: null, unknown: 3 }
  })
})

it('reads a record from an older host without the newer fields, as unknowns', async () => {
  host.add('a', {
    roles: { worker: { agent: 'claude', model: 'model-a' }, judge: null },
    policy: {
      preset: 'until-done',
      sessionPolicy: 'fresh',
      handoff: null,
      advice: null,
      pacing: 'on-idle',
      asksBeforeNext: false,
      checkpointRecovery: null,
      limits: ['iterations'],
      asksBeforeReset: false,
      edited: false
    },
    races: undefined,
    decisions: undefined,
    checkpoints: undefined
  })
  await sync()
  expect(loops.get('a')?.summary).toMatchObject({
    roles: { otherWorkers: null },
    policy: { agents: null, race: null },
    races: { total: null, applied: null, workersStarted: null },
    decisions: { usageLimitWaits: null },
    checkpointsKept: null
  })
})

it('reads every loop that changed when a person asks, also an open one', async () => {
  host.add('a')
  host.add('b', { state: 'open', outcome: null })
  await sync()
  host.reads.length = 0
  host.add('b', { revision: 'r2' })
  await ask()
  expect(host.reads).toEqual(['b'])
  expect(loops.get('b')?.summary).toMatchObject({ revision: 'r2', state: 'ended' })
  await ask()
  expect(host.reads).toEqual(['b'])
})

it('lists again what an earlier pass had listed before a person asked', async () => {
  for (const id of ['a', 'b', 'c']) {
    host.add(id, { state: 'open', outcome: null })
  }
  await sync()
  host.pageSize = 1
  host.onPage = () => {
    clock += 15_000
  }
  await sync()
  expect(loops.sync()).toMatchObject({ isPartial: true })

  host.onPage = () => {}
  host.add('a', { revision: 'r2', state: 'open', outcome: null })
  await ask()
  expect(loops.get('a')?.summary?.revision).toBe('r2')
  expect(loops.sync()).toMatchObject({ isPartial: false, completeAt: clock })
})

it('follows the job’s pass when a person asks during it, once for two presses', async () => {
  for (const id of ['a', 'b', 'c']) {
    host.add(id, { state: 'open', outcome: null })
  }
  await sync()
  for (const id of ['a', 'b', 'c']) {
    host.add(id, { revision: 'r2', state: 'open', outcome: null })
  }
  host.add('new')
  host.add('newer')
  host.reads.length = 0
  let lists = 0
  host.onPage = () => {
    lists += 1
  }
  const presses: Promise<void>[] = []
  host.onRead = () => {
    host.onRead = () => {}
    presses.push(ask(), ask())
    // the wait for the job doesn't come out of the person's time
    clock += 30_000
  }
  await sync()
  // the job stops after the read that it was doing
  expect(host.reads).toEqual(['new'])
  await Promise.all([...presses, sync()])
  expect(host.reads).toEqual(['new', 'newer', 'a', 'b', 'c'])
  expect(lists).toBe(2)
  expect(loops.sync()).toMatchObject({ isPartial: false, waiting: 0 })
})

it('reads what changed after an earlier press listed it, once for all later presses', async () => {
  host.add('a', { state: 'open', outcome: null })
  host.add('b')
  const presses: Promise<void>[] = []
  host.onRead = () => {
    if (host.reads.at(-1) === 'b') {
      host.onRead = () => {}
      host.add('a', { revision: 'r2' })
      presses.push(ask(), ask())
    }
  }
  await ask()
  await Promise.all(presses)
  expect(host.reads).toEqual(['a', 'b', 'a'])
  expect(loops.get('a')?.summary).toMatchObject({ revision: 'r2', state: 'ended' })
})

it('counts only the restores that went through, and none it can’t be sure of', async () => {
  const restores = ['applied', 'rolled-back', 'conflict', 'applying'].map((state, index) => ({
    seq: index + 1,
    at: clock,
    checkpoint: 1,
    trigger: 'automatic',
    state
  }))
  const { omitted } = hostLoop('a')
  host.add('a', { restores })
  host.add('newer', { restores: [...restores, { ...restores[0], state: null }] })
  host.add('long', { restores, omitted: { ...omitted, restores: 3 } })
  await sync()
  expect(['a', 'newer', 'long'].map((id) => loops.get(id)?.summary?.restores)).toEqual([
    1,
    null,
    null
  ])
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
  const secondAt = clock
  await sync()
  expect(kept()).toEqual(['a', 'b', 'c'])
  expect(loops.sync()).toMatchObject({ completeAt, isPartial: true, problem: null })

  host.onPage = () => {}
  await sync()
  expect(kept()).toEqual(['a', 'b'])
  // what changed since that list began may be missing from it
  expect(loops.sync()).toMatchObject({ completeAt: secondAt, isPartial: false })
})

it('reaches the newest loops of a list that is too long for one pass', async () => {
  const ids = ['a', 'b', 'c', 'd', 'e']
  ids.forEach((id) => host.add(id))
  host.pageSize = 1
  host.onPage = () => {
    clock += 15_000
  }
  for (const [index] of ids.entries()) {
    expect(kept()).toHaveLength(index)
    await sync()
  }
  expect(kept()).toEqual(ids)
  expect(host.reads).toEqual(ids)
  expect(loops.sync()).toMatchObject({ isPartial: false, waiting: 0 })
})

it('reaches the newest loops of a long list when a person asks again, and uses all of the time', async () => {
  const ids = ['a', 'b', 'c', 'd', 'e']
  ids.forEach((id) => host.add(id))
  host.pageSize = 1
  host.onPage = () => {
    clock += 6_000
  }
  await ask()
  // one more than half of the time allows
  expect(kept()).toEqual(['a', 'b', 'c'])
  await ask()
  expect(kept()).toEqual(ids)
  expect(host.reads).toEqual(ids)
})

it('never touches the loops of another project', async () => {
  const other = new StoredLoops(db, 'project:other')
  host.add('a')
  await sync()
  host.records.clear()
  await sync('project:other', other)
  expect(kept()).toEqual(['a'])
  host.add('b')
  await sync('project:other', other)
  expect(kept()).toEqual(['a'])
  expect(other.list().map(({ loopId }) => loopId)).toEqual(['b'])
})

it('remembers when no list was read for a long time, also after reading resumes', async () => {
  host.add('a')
  await sync()
  const from = clock
  clock += 10 * MINUTE
  host.failure = 'scope_denied'
  await sync()
  clock += 80 * MINUTE
  host.failure = null
  await sync()
  const to = clock
  clock += 5 * MINUTE
  await sync()
  expect(loops.sync()).toMatchObject({ completeAt: clock, problem: null, gaps: [{ from, to }] })
})

it('goes on with an unfinished list in the next tick, and otherwise waits five minutes', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: clock })
  const run = () =>
    loopSteps.run(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the step reads only the history of loops.
      { loopHistory: host } as unknown as Context,
      [PROJECT],
      async (_projectKey, work) => work(db),
      Date.now() + 20_000
    )
  host.add('a')
  host.add('b')
  host.pageSize = 1
  host.onPage = () => vi.setSystemTime(Date.now() + 15_000)
  await run()
  expect(kept()).toEqual(['a'])
  host.onPage = () => {}
  await run()
  expect(kept()).toEqual(['a', 'b'])

  host.add('c')
  vi.setSystemTime(Date.now() + MINUTE)
  await run()
  expect(kept()).toEqual(['a', 'b'])
  vi.setSystemTime(Date.now() + 4 * MINUTE)
  await run()
  expect(kept()).toEqual(['a', 'b', 'c'])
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
  expect(loops.sync()).toMatchObject({ checkedAt: clock, completeAt, problem: failure })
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
  clock += MINUTE
  await ask()
  expect(host.reads).toHaveLength(3)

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

it('has the link again when a loop was missing from a list and comes back', async () => {
  host.add('a')
  host.add('b')
  await sync()
  const work = { issueKey: 'manual:SHOP-1', by: 'owner', at: clock, note: 'Its work.' }
  loops.link('a', work)

  host.records.clear()
  await sync()
  expect(kept()).toEqual([])
  expect(loops.get('a')).toBeNull()
  // still missing, so nothing may drop it later
  clock += 5 * MINUTE
  await sync()

  host.add('a')
  host.add('b')
  await sync()
  expect(kept()).toEqual(['a', 'b'])
  expect(loops.get('a')).toMatchObject({ link: work, links: [work], summary: { iterations: 3 } })
  expect(loops.get('b')?.links).toEqual([])
})

it('keeps nothing but the link of a loop that is gone, and not even that once a person deletes the runs', async () => {
  host.add('a', { roles: { worker: { agent: 'claude', model: 'gone-model' }, judge: null } })
  await sync()
  loops.link('a', { issueKey: 'manual:SHOP-1', by: 'owner', at: clock, note: 'Its work.' })
  host.records.clear()
  await sync()
  const stored = () => JSON.stringify(db.db.prepare('SELECT * FROM evaluation_states').all())
  expect(stored()).toContain('manual:SHOP-1')
  expect(stored()).not.toContain('gone-model')
  deleteLoops(db, PROJECT)
  expect(stored()).toBe('[]')
})
