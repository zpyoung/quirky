import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { raceOf } from '../../shared/fork-loops/adaptive-loop.test-fixture'
import {
  createHandoff,
  resolveHandoffPolicy,
  type HandoffManifest
} from '../../packages/plugin-sdk/handoff'
import { HANDOFF_FIXTURES } from '../../packages/plugin-sdk/handoff-fixtures'
import { assessProgress, type RefereeRecord } from '../../packages/plugin-sdk/referee'
import { REFEREE_FIXTURES } from '../../packages/plugin-sdk/referee-fixtures'
import type { AdaptiveLoopConfig } from '../../shared/fork-loops/adaptive-objective'
import type { NewLoopObservation } from '../../shared/fork-loops/adaptive-observation'
import type { LoopConfig } from '../../shared/fork-loops/loop-types'
import Database from '../sqlite/sync-database'
import { LOOP_ADAPTIVE_SCHEMA_SQL } from './loop-adaptive-schema'
import { LOOP_SCHEMA_V1_SQL } from './loop-base-schema'
import { LoopCheckpointChoiceStore } from './loop-checkpoint-choice-store'
import { LOOP_SCHEMA_V3_SQL } from './loop-checkpoint-schema'
import { LoopDatabase, LoopStoreError, type LoopInsert } from './loop-database'
import { LOOP_FLOW_SCHEMA_SQL } from './loop-flow-schema'
import { LoopHandoffRecords } from './loop-handoff-records'
import { LOOP_HANDOFF_SCHEMA_SQL } from './loop-handoff-schema'
import { OBSERVATION_ROUNDS_KEPT } from './loop-objective-records'
import { LoopRefereeRecords } from './loop-referee-records'
import { LOOP_REFEREE_SCHEMA_SQL } from './loop-referee-schema'
import { LoopNestedWorkStore } from './loop-nested-work-store'
import { LOOP_SCHEMA_V2_SQL } from './loop-objective-schema'
import { LOOP_RESULT_COMPARISON_SCHEMA_SQL } from './loop-result-comparison-schema'
import { rubricOf } from './loop-rubric.test-support'
import { LoopRaceStore } from './loop-race-store'
import { TWO_AGENTS } from './loop-agent-plan.test-support'
import { LOOP_AGENT_PLAN_SCHEMA_SQL } from './loop-agent-plan-schema'
import { LOOP_RACE_RECORDS_SCHEMA_SQL, LOOP_RACE_SCHEMA_SQL } from './loop-race-schema'
import { LOOP_RESET_APPROVAL_SCHEMA_SQL } from './loop-reset-approval-schema'
import { LoopStore } from './loop-store'

const CONFIG: LoopConfig = {
  promptSource: { kind: 'repeat', body: 'keep going' },
  pacing: { kind: 'interval', minutes: 15, anchor: 'wall-clock' },
  sessionPolicy: 'continue',
  done: { check: { command: 'pnpm test', timeoutSeconds: 120, runWhen: 'every-iteration' } },
  caps: { maxIterations: 10, maxCostUsd: 2.5 },
  noProgress: true,
  protectedPaths: ['src/**'],
  checkpointCommits: false,
  askBeforeNext: false,
  resumeAtLimitReset: true
}

function loopInput(id: string, overrides: Partial<LoopInsert> = {}): LoopInsert {
  return {
    id,
    worktreeId: 'wt-1',
    workspaceKind: 'git',
    executionHostId: 'local',
    name: `Loop ${id}`,
    slug: `loop-${id}`,
    agent: 'claude',
    preset: 'interval',
    config: CONFIG,
    state: 'running',
    ...overrides
  }
}

let database: LoopDatabase
let clock: number
let store: LoopStore

beforeEach(() => {
  database = new LoopDatabase(':memory:')
  clock = 1_000
  store = new LoopStore(database, () => clock)
})

afterEach(() => {
  database.close()
})

function readyManifest(): HandoffManifest {
  const ready = HANDOFF_FIXTURES.map(({ policy, request }) =>
    createHandoff({ ...request, resolution: resolveHandoffPolicy(policy) })
  ).find(({ status }) => status === 'ready')
  if (ready?.status !== 'ready') {
    throw new Error('No fixture is ready')
  }
  return ready.manifest
}

function addIterations(loopId: string, count: number): void {
  for (let n = 1; n <= count; n += 1) {
    store.insertIteration(loopId, { n, attempt: 0, promptSent: `p${n}`, startedAt: n })
  }
}

describe('LoopStore construction', () => {
  it('does not open the database until first use', () => {
    const lazy = new LoopDatabase(':memory:')
    const spy = vi.spyOn(lazy, 'connection')
    const lazyStore = new LoopStore(lazy)
    expect(spy).not.toHaveBeenCalled()
    lazyStore.listLoops()
    expect(spy).toHaveBeenCalled()
    lazy.close()
  })
})

describe('loops', () => {
  it('round-trips a loop and its config', () => {
    const inserted = store.insertLoop(
      loopInput('a', { launchOverrides: { model: 'opus', optionValues: { fast: true } } })
    )
    expect(inserted.createdAt).toBe(1_000)
    expect(inserted.updatedAt).toBe(1_000)
    expect(inserted.endedAt).toBeNull()
    expect(inserted.detached).toBe(false)
    expect(inserted.iterationsCompleted).toBe(0)

    const fetched = store.getLoop('a')
    expect(fetched).toEqual(inserted)
    expect(fetched?.config).toEqual(CONFIG)
    expect(fetched?.launchOverrides).toEqual({ model: 'opus', optionValues: { fast: true } })
  })

  it('returns null for an unknown loop', () => {
    expect(store.getLoop('missing')).toBeNull()
  })

  it('updates fields, bumps updatedAt, and clears nullable columns', () => {
    store.insertLoop(loopInput('a', { tabId: 'tab', paneKey: 'pane', ptyId: 'pty' }))
    clock = 2_000
    const updated = store.updateLoop('a', {
      state: 'paused',
      pauseReason: 'user',
      pauseDetail: 'stopped by hand',
      iterationsCompleted: 3,
      activeMs: 500,
      costUsd: 0.4,
      detached: true,
      ptyId: null,
      nextIterationAt: 9_000,
      config: { ...CONFIG, askBeforeNext: true }
    })
    expect(updated).toMatchObject({
      state: 'paused',
      pauseReason: 'user',
      pauseDetail: 'stopped by hand',
      iterationsCompleted: 3,
      activeMs: 500,
      costUsd: 0.4,
      detached: true,
      ptyId: null,
      tabId: 'tab',
      nextIterationAt: 9_000,
      updatedAt: 2_000,
      createdAt: 1_000,
      endedAt: null
    })
    expect(updated.config.askBeforeNext).toBe(true)
    expect(store.getLoop('a')).toEqual(updated)
  })

  it('stamps endedAt the first time a loop reaches a terminal state', () => {
    store.insertLoop(loopInput('a'))
    clock = 3_000
    expect(store.updateLoop('a', { state: 'completed' }).endedAt).toBe(3_000)
    clock = 4_000
    expect(store.updateLoop('a', { iterationsCompleted: 1 }).endedAt).toBe(3_000)
  })

  it('throws loop_not_found when updating an unknown loop', () => {
    expect(() => store.updateLoop('missing', { state: 'paused' })).toThrow(
      expect.objectContaining({ code: 'loop_not_found' })
    )
  })

  it('lists loops newest-updated first and filters by worktree', () => {
    store.insertLoop(loopInput('a'))
    clock = 2_000
    store.insertLoop(loopInput('b', { worktreeId: 'wt-2' }))
    clock = 3_000
    store.insertLoop(loopInput('c'))
    expect(store.listLoops().map((loop) => loop.id)).toEqual(['c', 'b', 'a'])
    expect(store.listLoops({ worktreeId: 'wt-1' }).map((loop) => loop.id)).toEqual(['c', 'a'])
    expect(store.listLoops({ worktreeId: 'none' })).toEqual([])
  })
})

describe('iterations', () => {
  beforeEach(() => {
    store.insertLoop(loopInput('a'))
  })

  it('upserts by (loop_id, n, attempt)', () => {
    store.insertIteration('a', { n: 1, attempt: 0, promptSent: 'first', startedAt: 10 })
    store.insertIteration('a', {
      n: 1,
      attempt: 0,
      promptSent: 'second',
      startedAt: 10,
      endedAt: 20,
      endReason: 'settled'
    })
    store.insertIteration('a', { n: 1, attempt: 1, promptSent: 'retry', startedAt: 30 })
    const rows = store.listIterations('a')
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({
      n: 1,
      attempt: 0,
      promptSent: 'second',
      endedAt: 20,
      endReason: 'settled'
    })
    expect(rows[1]).toMatchObject({ n: 1, attempt: 1, promptSent: 'retry', endedAt: null })
  })

  it('round-trips evidence columns and updates them in place', () => {
    store.insertIteration('a', { n: 1, attempt: 0, promptSent: 'p', startedAt: 10 })
    const updated = store.updateIteration('a', 1, 0, {
      endedAt: 50,
      endReason: 'settled',
      check: {
        ran: true,
        pass: false,
        exitCode: 1,
        timedOut: false,
        stdoutTail: 'o'.repeat(5_000),
        stderrTail: 'e',
        durationMs: 12
      },
      evaluator: { verdict: 'not-met', reason: 'tests red' },
      diff: { added: 4, removed: 1, files: ['a.ts'] },
      costUsd: 0.12,
      markers: [{ kind: 'blocked', text: 'need key' }],
      outputTail: 'x'.repeat(20_000),
      treeBefore: 'tree-a',
      treeAfter: 'tree-b'
    })
    expect(updated.check?.stdoutTail).toHaveLength(4_000)
    expect(updated.check?.stderrTail).toBe('e')
    expect(updated.outputTail).toHaveLength(16 * 1024)
    expect(updated).toMatchObject({
      evaluator: { verdict: 'not-met', reason: 'tests red' },
      diff: { added: 4, removed: 1, files: ['a.ts'] },
      costUsd: 0.12,
      markers: [{ kind: 'blocked', text: 'need key' }],
      treeBefore: 'tree-a',
      treeAfter: 'tree-b'
    })
    expect(store.listIterations('a')[0]).toEqual(updated)
  })

  it('round-trips protected path hits, checkpoint commit, and error', () => {
    const inserted = store.insertIteration('a', {
      n: 1,
      attempt: 0,
      promptSent: 'p',
      startedAt: 10,
      protectedPathHits: ['src/a.ts', 'src/b.ts'],
      checkpointCommit: 'abc123',
      error: 'checkpoint commit failed'
    })
    expect(inserted).toMatchObject({
      protectedPathHits: ['src/a.ts', 'src/b.ts'],
      checkpointCommit: 'abc123',
      error: 'checkpoint commit failed'
    })
    const updated = store.updateIteration('a', 1, 0, {
      protectedPathHits: [],
      checkpointCommit: null,
      error: 'again'
    })
    expect(updated).toMatchObject({ protectedPathHits: [], checkpointCommit: null, error: 'again' })
    expect(store.listIterations('a')[0]).toEqual(updated)

    store.insertIteration('a', { n: 2, attempt: 0, promptSent: 'p', startedAt: 20 })
    expect(store.listIterations('a')[1]).toMatchObject({
      protectedPathHits: [],
      checkpointCommit: null,
      error: null
    })
  })

  it('keeps the tail of an oversized output', () => {
    store.insertIteration('a', {
      n: 1,
      attempt: 0,
      promptSent: 'p',
      startedAt: 10,
      outputTail: `${'a'.repeat(16 * 1024)}END`
    })
    const tail = store.listIterations('a')[0].outputTail
    expect(tail).toHaveLength(16 * 1024)
    expect(tail?.endsWith('END')).toBe(true)
  })

  it('throws loop_not_found when updating an unknown iteration', () => {
    expect(() => store.updateIteration('a', 9, 0, { endedAt: 1 })).toThrow(
      expect.objectContaining({ code: 'loop_not_found' })
    )
  })

  it('returns the latest rows in chronological order when limited', () => {
    addIterations('a', 5)
    expect(store.listIterations('a', { limit: 2 }).map((row) => row.n)).toEqual([4, 5])
    expect(store.listIterations('a').map((row) => row.n)).toEqual([1, 2, 3, 4, 5])
  })

  it('applies the limit after dropping unfinished rows when finishedOnly is set', () => {
    addIterations('a', 3)
    store.updateIteration('a', 1, 0, { endedAt: 5, endReason: 'settled' })
    store.updateIteration('a', 2, 0, { endedAt: 6, endReason: 'settled' })
    expect(store.listIterations('a', { limit: 2, finishedOnly: true }).map((row) => row.n)).toEqual(
      [1, 2]
    )
    expect(store.listIterations('a', { limit: 2 }).map((row) => row.n)).toEqual([2, 3])
  })
})

describe('queue', () => {
  beforeEach(() => {
    store.insertLoop(loopInput('a', { preset: 'queue' }))
  })

  const bodies = (): string[] => store.listQueue('a').map((item) => item.body)

  it('adds at the end by default and at a position when given', () => {
    store.applyQueueOp('a', { op: 'add', body: 'one' })
    store.applyQueueOp('a', { op: 'add', body: 'two' })
    store.applyQueueOp('a', { op: 'add', body: 'zero', position: 0 })
    expect(bodies()).toEqual(['zero', 'one', 'two'])
    expect(store.listQueue('a').map((item) => item.position)).toEqual([0, 1, 2])
    expect(store.listQueue('a').every((item) => item.state === 'pending')).toBe(true)
  })

  it('moves, edits, and removes pending items', () => {
    store.applyQueueOp('a', { op: 'add', body: 'one' })
    store.applyQueueOp('a', { op: 'add', body: 'two' })
    store.applyQueueOp('a', { op: 'add', body: 'three' })
    const [one, , three] = store.listQueue('a')

    store.applyQueueOp('a', { op: 'move', id: three.id, position: 0 })
    expect(bodies()).toEqual(['three', 'one', 'two'])

    store.applyQueueOp('a', { op: 'edit', id: one.id, body: 'uno' })
    expect(bodies()).toEqual(['three', 'uno', 'two'])

    const remaining = store.applyQueueOp('a', { op: 'remove', id: one.id })
    expect(remaining.map((item) => item.body)).toEqual(['three', 'two'])
    expect(remaining.map((item) => item.position)).toEqual([0, 1])
  })

  it('rejects edits to an in-flight item with loop_invalid_transition', () => {
    const [item] = store.applyQueueOp('a', { op: 'add', body: 'one' })
    store.setQueueItemState('a', item.id, 'in-flight')
    for (const op of [
      { op: 'edit', id: item.id, body: 'x' },
      { op: 'move', id: item.id, position: 0 },
      { op: 'remove', id: item.id }
    ] as const) {
      expect(() => store.applyQueueOp('a', op)).toThrow(
        expect.objectContaining({ code: 'loop_invalid_transition' })
      )
    }
    expect(bodies()).toEqual(['one'])
  })

  it('throws loop_not_found for an unknown queue item or loop', () => {
    expect(() => store.applyQueueOp('a', { op: 'remove', id: 'nope' })).toThrow(
      expect.objectContaining({ code: 'loop_not_found' })
    )
    expect(() => store.applyQueueOp('missing', { op: 'add', body: 'x' })).toThrow(
      expect.objectContaining({ code: 'loop_not_found' })
    )
  })

  it('counts each taking of an item, not each write while it is in flight', () => {
    const [item] = store.applyQueueOp('a', { op: 'add', body: 'x' })
    const claimAfter = (...states: ('pending' | 'in-flight' | 'done')[]) => {
      states.forEach((state) => store.setQueueItemState('a', item?.id ?? '', state))
      return store.listQueue('a')[0]?.claim
    }
    expect(claimAfter('in-flight', 'in-flight')).toBe(1)
    expect(claimAfter('done', 'pending', 'in-flight')).toBe(2)
  })

  it('tracks item state transitions', () => {
    const [item] = store.applyQueueOp('a', { op: 'add', body: 'one' })
    store.setQueueItemState('a', item.id, 'done')
    expect(store.listQueue('a')[0].state).toBe('done')
  })
})

describe('steer notes', () => {
  beforeEach(() => {
    store.insertLoop(loopInput('a'))
  })

  it('hands each pending note out once, oldest first', () => {
    store.addSteerNote('a', 'use the cache')
    clock = 1_500
    store.addSteerNote('a', 'skip lint')
    const first = store.takePendingSteerNotes('a', 3)
    expect(first.map((note) => note.body)).toEqual(['use the cache', 'skip lint'])
    expect(first.every((note) => note.consumedByIteration === 3)).toBe(true)
    expect(store.takePendingSteerNotes('a', 4)).toEqual([])
  })

  it('delivers a note added after an earlier take on the next take', () => {
    store.addSteerNote('a', 'one')
    store.takePendingSteerNotes('a', 1)
    const note = store.addSteerNote('a', 'two')
    expect(note).toMatchObject({ loopId: 'a', body: 'two', consumedByIteration: null })
    expect(store.takePendingSteerNotes('a', 2).map((n) => n.body)).toEqual(['two'])
  })

  it('does not leak notes across loops', () => {
    store.insertLoop(loopInput('b'))
    store.addSteerNote('a', 'for a')
    expect(store.takePendingSteerNotes('b', 1)).toEqual([])
    expect(store.takePendingSteerNotes('a', 1)).toHaveLength(1)
  })
})

describe('iteration retention', () => {
  it('keeps the last 200 iterations of ended loops and all of live ones', () => {
    store.insertLoop(loopInput('ended'))
    store.insertLoop(loopInput('live'))
    store.insertLoop(loopInput('paused'))
    addIterations('ended', 250)
    addIterations('live', 250)
    addIterations('paused', 250)
    store.updateLoop('ended', { state: 'completed' })
    store.updateLoop('paused', { state: 'paused' })

    const deleted = store.pruneEndedLoopIterations()

    expect(deleted).toBe(50)
    const ended = store.listIterations('ended', { limit: 1_000 })
    expect(ended).toHaveLength(200)
    expect(ended[0].n).toBe(51)
    expect(ended[199].n).toBe(250)
    expect(store.listIterations('live', { limit: 1_000 })).toHaveLength(250)
    expect(store.listIterations('paused', { limit: 1_000 })).toHaveLength(250)
  })

  it('honors a custom keep and treats stopped loops as ended', () => {
    store.insertLoop(loopInput('a'))
    addIterations('a', 10)
    store.updateLoop('a', { state: 'stopped' })
    expect(store.pruneEndedLoopIterations(3)).toBe(7)
    expect(store.listIterations('a').map((row) => row.n)).toEqual([8, 9, 10])
  })

  it('drops the handoffs of the iterations it removes', () => {
    const records = new LoopHandoffRecords(database)
    const manifest = readyManifest()
    for (const id of ['ended', 'live']) {
      store.insertLoop(loopInput(id))
      addIterations(id, 4)
      for (const n of [1, 2, 3, 4]) {
        records.save(id, {
          n,
          attempt: 0,
          state: 'sent',
          manifest,
          paneKey: null,
          unclosedPaneKey: null,
          steerNoteIds: []
        })
      }
    }
    store.updateLoop('ended', { state: 'completed' })
    store.pruneEndedLoopIterations(1)
    expect(records.list('ended').map(({ n }) => n)).toEqual([4])
    expect(records.list('live')).toHaveLength(4)
  })

  it('drops the advice about the iterations it removes and lists the newest', () => {
    const records = new LoopRefereeRecords(database)
    const [{ input }] = REFEREE_FIXTURES
    const record: RefereeRecord = {
      version: 1,
      policyRevision: 1,
      at: input.at,
      basis: { subject: input.subject, objective: input.objective, attempt: '1' },
      mode: 'advise',
      source: 'rules',
      recommendation: assessProgress(input),
      veto: { reason: 'advisory_only', subject: null },
      effective: null,
      cost: { ms: 0, usd: 0 },
      outcome: null
    }
    store.insertLoop(loopInput('ended'))
    addIterations('ended', 4)
    for (const n of [1, 2, 3, 4]) {
      records.add('ended', { n, attempt: 0 }, record)
    }
    expect(records.list('ended', 2).map(({ n }) => n)).toEqual([3, 4])
    store.updateLoop('ended', { state: 'completed' })
    store.pruneEndedLoopIterations(1)
    expect(records.list('ended')).toEqual([{ seq: 4, n: 4, attempt: 0, record }])
  })
})

describe('adaptive objectives', () => {
  const adaptive: AdaptiveLoopConfig = {
    version: 1,
    evidenceScope: 'loop',
    objective: {
      kind: 'maintain',
      metric: { command: 'bench', timeoutSeconds: 60, unit: 'ms' },
      healthy: { max: 100 },
      sampleEveryMinutes: 15,
      recovery: { consecutiveSamples: 1 }
    }
  }
  const config: LoopConfig = { ...CONFIG, done: {}, adaptive }
  const observation = (revision: number): NewLoopObservation => ({
    at: 5,
    iteration: null,
    scope: 'loop',
    objectiveRevision: revision,
    signalId: 'metric',
    source: { kind: 'metric', subject: 'bench' },
    input: null,
    value: { kind: 'unknown', reason: 'no reading' },
    reliability: 'unavailable',
    evidence: [],
    outputTail: null
  })

  it('round-trips an objective and its pause while an older build can still read the row', () => {
    const referee = { version: 1, mode: 'act' } as const
    store.insertLoop(loopInput('a', { config: { ...config, referee } }))
    const pauseReason = 'measurement-unavailable'
    expect(store.updateLoop('a', { state: 'paused', pauseReason })).toMatchObject({
      config: { ...config, referee },
      pauseReason,
      objective: { revision: 1 }
    })
    const readRow = () =>
      database.connection().prepare('SELECT config_json, pause_reason FROM loops').get()
    expect(JSON.stringify(readRow())).not.toMatch(/adaptive|referee/)
    expect(readRow()).toMatchObject({ pause_reason: 'unverifiable' })
    expect(store.updateLoop('a', { pauseReason: 'cap-time' }).pauseReason).toBe('cap-time')
    expect(store.updateLoop('a', { pauseReason: null }).pauseReason).toBeNull()
  })

  it('keeps flow queries and their baseline where an older build can still read the row', () => {
    const asking = { ...CONFIG, flowQueries: true }
    expect(store.insertLoop(loopInput('a', { config: asking }))).toMatchObject({
      config: asking,
      flowBaseline: null
    })
    store.updateLoop('a', { flowBaseline: 'c'.repeat(40) })
    const row = database.connection().prepare('SELECT config_json FROM loops').get()
    expect(JSON.stringify(row)).not.toContain('flowQueries')
    expect(store.updateLoop('a', { state: 'paused' })).toMatchObject({ config: asking })
    const off = store.updateLoop('a', { config: { ...CONFIG, flowQueries: false } })
    expect(off).toMatchObject({ flowBaseline: 'c'.repeat(40) })
    expect(off.config).toEqual(CONFIG)
  })

  const signal = { required: true, runWhen: 'every-iteration' } as const
  it.each<[string, AdaptiveLoopConfig['objective']]>([
    [
      'complete',
      {
        kind: 'complete',
        signals: [
          { ...signal, id: 'done', probe: { kind: 'evaluator', condition: 'Tests pass' } },
          { ...signal, id: 'brief', probe: { kind: 'rubric', rubric: rubricOf() } }
        ]
      }
    ],
    [
      'improve',
      {
        kind: 'improve',
        metric: { command: 'bench', timeoutSeconds: 60, unit: 'ms' },
        direction: 'decrease',
        minimumChange: 1,
        comparison: rubricOf(undefined, { pairwise: true }),
        tradeoffs: {
          metrics: [
            {
              id: 'time',
              command: 'time-bench',
              timeoutSeconds: 60,
              unit: 's',
              direction: 'decrease',
              minimumChange: 1
            }
          ]
        }
      }
    ]
  ])(
    'keeps the rubric or trade-offs of %s goals, and out of what an older build reads',
    (_kind, objective) => {
      const judged: LoopConfig = { ...config, adaptive: { ...adaptive, objective } }
      store.insertLoop(loopInput('a', { config: judged }))
      store.recordDecision('a', {
        at: 5,
        explanation: {
          outcome: 'iterating',
          reason: 'unmet',
          detail: '',
          objectiveRevision: 1,
          scope: null,
          progress: null,
          unmet: [],
          baseline: null,
          current: null,
          best: null,
          evidence: []
        },
        basis: {
          loop: judged,
          state: {
            state: 'running',
            iterationsCompleted: 0,
            activeMs: 0,
            costUsd: 0,
            consecutiveCrashesThisIteration: 0,
            maxIterationsGranted: null,
            lastIterationEndedAt: null,
            nextWallClockTickAt: null
          },
          now: 5,
          hold: {
            userPaused: false,
            stopRequested: null,
            awaitingApproval: false,
            connection: 'live',
            userTyping: false
          },
          objective: { revision: 1, since: {} },
          currentInput: null,
          attemptsSince: 0,
          reviewedHitsThrough: 0,
          observationsThrough: 0,
          iterationsThrough: null,
          latest: null
        }
      })
      expect(store.getLoop('a')?.config).toEqual(judged)
      expect(store.listDecisions('a')[0]?.basis.loop).toEqual(judged)
      const readByOlderBuilds = JSON.stringify(
        database
          .connection()
          .prepare('SELECT adaptive_json, basis_json FROM objective_revisions, objective_decisions')
          .all()
      )
      expect(readByOlderBuilds).toContain(objective.kind)
      expect(readByOlderBuilds).not.toMatch(/criteria|comparison|tradeoffs/)
      const readByRubricBuilds = database
        .connection()
        .prepare('SELECT full_adaptive_json FROM objective_revisions')
        .all()
      expect(JSON.stringify(readByRubricBuilds)).not.toContain('tradeoffs')
    }
  )

  it('keeps a budget, a checkpoint policy and races out of the config an older build reads', () => {
    const budget = { required: ['time' as const], maxResets: 2 }
    const checkpoints = { version: 1, explorationIterations: 2, recovery: 'ask' } as const
    const race = raceOf(3)
    store.insertLoop(
      loopInput('a', { config: { ...config, budget, checkpoints, race, resetApproval: 'ask' } })
    )
    expect(store.getLoop('a')?.config).toMatchObject({
      budget,
      checkpoints,
      race,
      resetApproval: 'ask'
    })
    const readRow = () => database.connection().prepare('SELECT config_json FROM loops').get()
    expect(JSON.stringify(readRow())).not.toMatch(
      /maxResets|explorationIterations|approaches|resetApproval/
    )
    expect(store.updateLoop('a', { config }).config).toEqual(config)
  })

  it('moves a revision only for a change that makes what a person saw out of date', () => {
    store.insertLoop(loopInput('a', { config }))
    const moves = (patch: Parameters<LoopStore['updateLoop']>[1]) =>
      store.updateLoop('a', patch).revisions
    expect(moves({ activeMs: 5, state: 'needs-you' })).toEqual({ action: 0, config: 0 })
    expect(moves({ config })).toEqual({ action: 0, config: 0 })
    expect(moves({ state: 'paused' })).toEqual({ action: 1, config: 0 })
    expect(moves({ config: { ...config, budget: { maxResets: 1 } } })).toEqual({
      action: 2,
      config: 1
    })
  })

  it('numbers each new objective, never reuses a number, and keeps earlier observations', () => {
    store.insertLoop(loopInput('a', { config }))
    store.recordObservations('a', [observation(1)])
    expect(store.updateLoop('a', { config: { ...config, caps: {} } }).objective?.revision).toBe(1)
    expect(store.updateLoop('a', { config: CONFIG }).objective).toBeNull()
    const back = store.updateLoop('a', { config })
    expect(back.objective).toEqual({ revision: 2, since: { metric: 2 } })
    expect(store.recordObservations('a', [observation(2)])).toMatchObject([{ seq: 2, round: 2 }])
    expect(store.listObservations('a').map((row) => row.objectiveRevision)).toEqual([1, 2])
  })

  it('keeps only the newest rounds of a watch that never ends', () => {
    store.insertLoop(loopInput('a', { config }))
    for (let round = 0; round < OBSERVATION_ROUNDS_KEPT + 3; round += 1) {
      store.recordObservations('a', [observation(1)])
    }
    const rounds = store.listObservations('a').map(({ round }) => round)
    expect(rounds).toHaveLength(OBSERVATION_ROUNDS_KEPT)
    expect(rounds.at(-1)).toBe(OBSERVATION_ROUNDS_KEPT + 3)
  })

  /** Fills a `version` database the way a build of that time would, then reads it with this one. */
  function upgradeFrom(
    version: number,
    fill: (old: Database.Database) => void,
    read: (upgraded: LoopDatabase) => void
  ): void {
    const directory = mkdtempSync(join(tmpdir(), 'loops-old-'))
    try {
      mkdirSync(join(directory, 'fork-loops'))
      const old = new Database(join(directory, 'fork-loops', 'loops.db'))
      const steps = [
        LOOP_SCHEMA_V1_SQL,
        LOOP_SCHEMA_V2_SQL,
        LOOP_SCHEMA_V3_SQL,
        LOOP_ADAPTIVE_SCHEMA_SQL,
        LOOP_RESULT_COMPARISON_SCHEMA_SQL,
        LOOP_FLOW_SCHEMA_SQL,
        LOOP_HANDOFF_SCHEMA_SQL,
        LOOP_REFEREE_SCHEMA_SQL,
        LOOP_AGENT_PLAN_SCHEMA_SQL,
        LOOP_RACE_SCHEMA_SQL,
        LOOP_RACE_RECORDS_SCHEMA_SQL,
        LOOP_RESET_APPROVAL_SCHEMA_SQL
      ]
      steps.slice(0, version).forEach((sql) => old.exec(sql))
      old.pragma(`user_version = ${version}`)
      old
        .prepare(
          `INSERT INTO loops (id, worktree_id, workspace_kind, execution_host_id, name, slug, agent,
             preset, config_json, state, detached, iterations_completed, active_ms, skipped_ticks,
             created_at, updated_at)
           VALUES ('old', 'wt-1', 'git', 'local', 'Old', 'old', 'claude', 'interval', ?, 'paused',
             0, 4, 0, 0, 1, 1)`
        )
        .run(JSON.stringify(CONFIG))
      fill(old)
      old.close()
      const upgraded = new LoopDatabase(directory)
      read(upgraded)
      upgraded.close()
    } finally {
      rmSync(directory, { recursive: true })
    }
  }

  it.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])(
    'upgrades a version %i database in place and keeps its loops',
    (version) => {
      upgradeFrom(
        version,
        () => {},
        (upgraded) => {
          const loops = new LoopStore(upgraded)
          expect(loops.getLoop('old')).toMatchObject({
            config: CONFIG,
            iterationsCompleted: 4,
            objective: null,
            exploredThrough: 0,
            criticReviewedThrough: 0,
            agentPanes: [],
            flowBaseline: null,
            revisions: { action: 0, config: 0 }
          })
          const added = {
            budget: { maxResets: 1 },
            handoff: { version: 1, policy: 'handoff' },
            referee: { version: 1, mode: 'advise' },
            flowQueries: true,
            agents: TWO_AGENTS,
            race: raceOf(2),
            resetApproval: 'ask'
          } as const
          expect(
            loops.updateLoop('old', { config: { ...config, ...added }, flowBaseline: 'start' })
          ).toMatchObject({
            config: added,
            flowBaseline: 'start',
            revisions: { config: 1 }
          })
          const choices = new LoopCheckpointChoiceStore(upgraded)
          choices.set('old', 2, undefined)
          expect(choices.get('old')).toMatchObject({ checkpoint: 2 })
          expect(new LoopHandoffRecords(upgraded).list('old')).toEqual([])
          expect(new LoopRefereeRecords(upgraded).list('old')).toEqual([])
          const raced = new LoopRaceStore(upgraded).create('old', {
            id: 'race-1',
            config: raceOf(2),
            purpose: 'apply',
            compareWith: null,
            trigger: 'person'
          })
          expect(raced).toMatchObject({ state: 'requested', config: raceOf(2) })
          expect(new LoopNestedWorkStore(upgraded).openSessions()).toEqual([])
        }
      )
    }
  )

  it('keeps the allowance, spending and attempts a version 4 build stored', () => {
    const operation = { opId: 'loop:old:i4:a0', kind: 'model' }
    upgradeFrom(
      4,
      (old) => {
        old
          .prepare('UPDATE loops SET budget_json = ?, config_revision = 3, action_revision = 5')
          .run(JSON.stringify({ maxResets: 2 }))
        old
          .prepare(
            `INSERT INTO loop_budget_operations
               (loop_id, op_id, n, attempt, state, record_json, created_at, updated_at)
             VALUES ('old', 'loop:old:i4:a0', 4, 0, 'settled', ?, 1, 1)`
          )
          .run(JSON.stringify(operation))
        old
          .prepare(
            `INSERT INTO loop_attempts (loop_id, n, attempt, disposition, attempt_json, created_at)
             VALUES ('old', 4, 0, 'kept', '{"n":4}', 1)`
          )
          .run()
      },
      (upgraded) => {
        const loop = new LoopStore(upgraded).getLoop('old')
        expect(loop).toMatchObject({
          config: { ...CONFIG, budget: { maxResets: 2 } },
          revisions: { action: 5, config: 3 }
        })
        expect(loop?.config).not.toHaveProperty('handoff')
        expect(loop?.config).not.toHaveProperty('referee')
        expect(loop?.config).not.toHaveProperty('agents')
        expect(loop?.config).not.toHaveProperty('race')
        const readAll = (table: string) =>
          upgraded.connection().prepare(`SELECT * FROM ${table}`).all()
        expect(readAll('loop_budget_operations')).toMatchObject([
          { op_id: operation.opId, record_json: JSON.stringify(operation) }
        ])
        expect(readAll('loop_attempts')).toMatchObject([{ n: 4, attempt_json: '{"n":4}' }])
      }
    )
  })
})

describe('read-only database', () => {
  it('rejects every write with loop_store_read_only but still reads', () => {
    store.insertLoop(loopInput('a'))
    vi.spyOn(database, 'isReadOnly').mockReturnValue(true)
    const rejected = expect.objectContaining({ code: 'loop_store_read_only' })
    expect(() => store.insertLoop(loopInput('b'))).toThrow(rejected)
    expect(() => store.updateLoop('a', { state: 'paused' })).toThrow(rejected)
    expect(() =>
      store.insertIteration('a', { n: 1, attempt: 0, promptSent: 'p', startedAt: 1 })
    ).toThrow(rejected)
    expect(() => store.updateIteration('a', 1, 0, { endedAt: 1 })).toThrow(rejected)
    expect(() => store.applyQueueOp('a', { op: 'add', body: 'x' })).toThrow(rejected)
    expect(() => store.setQueueItemState('a', 'x', 'done')).toThrow(rejected)
    expect(() => store.addSteerNote('a', 'x')).toThrow(rejected)
    expect(() => store.takePendingSteerNotes('a', 1)).toThrow(rejected)
    expect(() => store.pruneEndedLoopIterations()).toThrow(rejected)
    expect(store.getLoop('a')?.id).toBe('a')
    expect(store.listLoops()).toHaveLength(1)
    expect(new LoopStoreError('loop_store_read_only', 'x')).toBeInstanceOf(Error)
  })
})
