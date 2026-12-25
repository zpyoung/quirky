import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LoopDatabase } from './loop-database'
import { writeLoopRecords } from './loop-database-write'
import { closeHarnessDatabases, createHarness } from './loop-driver.test-support'
import {
  LoopRubricStore,
  rubricBinding,
  type RubricJudgmentDraft,
  type RubricMeasurementKey
} from './loop-rubric-store'
import { RUBRIC_PROMPT_VERSION } from './loop-rubric-prompt'
import { rubricOf, scored, SOURCES } from './loop-rubric.test-support'

let directory = ''

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'quirky-rubric-store-'))
})

afterEach(async () => {
  closeHarnessDatabases()
  await rm(directory, { recursive: true, force: true })
})

const KEY: RubricMeasurementKey = {
  loopId: 'loop-1',
  signalId: 'quality',
  n: 1,
  attempt: 0,
  binding: 'state-1'
}

function draft(callIds: string[]): RubricJudgmentDraft {
  return {
    signalId: 'quality',
    rubricId: 'brief',
    rubricRevision: 1,
    objectiveRevision: 1,
    outcome: 'pass',
    reasons: [],
    criteria: [],
    artifacts: [{ id: 'brief', kind: 'text', digest: 'd', unavailable: null }],
    assessor: { binary: 'claude', model: null },
    callIds
  }
}

function openStore() {
  const database = new LoopDatabase(() => directory)
  createHarness({ database })
  return { database, store: new LoopRubricStore(database) }
}

describe('LoopRubricStore', () => {
  it('still knows after a restart about a call that never came back', () => {
    const first = openStore()
    const callId = first.store.startCall(KEY, 'judgment-1', 'claude')
    first.database.close()

    const { store } = openStore()
    expect(store.calls(KEY)).toMatchObject([
      { id: callId, state: 'started', answers: null, costUsd: null, isMeasured: false }
    ])
    store.saveJudgment(KEY, 'judgment-1', draft([callId]))
    expect(store.judgments('loop-1').get('1.0')?.[0]?.calls).toEqual({
      count: 1,
      costUsd: null,
      unmeasured: 1
    })
  })

  it('settles a call once and ignores anything later', () => {
    const { store } = openStore()
    const id = store.startCall(KEY, 'judgment-1', 'claude')
    const settle = (score: number, costUsd: number) =>
      store.settleCall('loop-1', id, {
        answers: { sources: scored(score) },
        failure: null,
        model: null,
        usage: { costUsd, quality: 'reported' }
      })

    expect([settle(0, 0.02), settle(1, 9)]).toEqual([true, false])
    expect(store.calls(KEY)).toMatchObject([{ answers: { sources: { score: 0 } }, costUsd: 0.02 }])
  })

  it('adds up what is known and counts what is not', () => {
    const { store } = openStore()
    const ids = [0.02, 0.03, null].map((costUsd) => {
      const id = store.startCall(KEY, 'judgment-1', 'claude')
      const quality = costUsd === null ? 'unavailable' : 'estimated'
      store.settleCall('loop-1', id, {
        answers: null,
        failure: null,
        model: null,
        usage: { costUsd, quality }
      })
      return id
    })
    store.saveJudgment(KEY, 'judgment-1', draft(ids))

    const calls = store.judgments('loop-1').get('1.0')?.[0]?.calls
    expect(calls).toMatchObject({ count: 3, unmeasured: 1 })
    expect(calls?.costUsd).toBeCloseTo(0.05)
  })

  it('names the prompt version its calls share, and none when a call does not say', () => {
    const { database, store } = openStore()
    const versionOf = () => store.judgments('loop-1').get('1.0')?.at(-1)?.promptVersion
    store.saveJudgment(KEY, 'judgment-1', draft([]))
    expect(versionOf()).toBeUndefined()

    const ids = [1, 2].map(() => store.startCall(KEY, 'judgment-2', 'claude'))
    store.saveJudgment(KEY, 'judgment-2', draft(ids))
    expect(versionOf()).toBe(RUBRIC_PROMPT_VERSION)

    writeLoopRecords(database, (db) =>
      db.prepare('UPDATE loop_rubric_calls SET request_json = ? WHERE id = ?').run('{', ids[0])
    )
    expect(versionOf()).toBeUndefined()
  })

  it('shows the other judgments when one row is damaged', () => {
    const { database, store } = openStore()
    store.saveJudgment(KEY, 'judgment-1', draft([]))
    store.saveJudgment({ ...KEY, n: 2 }, 'judgment-2', draft([]))
    writeLoopRecords(database, (db) =>
      db
        .prepare('UPDATE loop_rubric_judgments SET judgment_json = ? WHERE id = ?')
        .run('{"outcome":"pass"}', 'judgment-1')
    )

    expect([...store.judgments('loop-1').keys()]).toEqual(['2.0'])
  })
})

describe('rubricBinding', () => {
  it.each([
    ['model', './loop-rubric-runner', { RUBRIC_ASSESSOR_MODEL: 'a-newer-model' }],
    ['version of the prompt', './loop-rubric-prompt', { RUBRIC_PROMPT_VERSION: 9999 }]
  ])('finds no answer that another %s gave', async (_name, module, constant) => {
    const { store } = openStore()
    const key = { ...KEY, binding: rubricBinding(subject) }
    const id = store.startCall(key, 'judgment-1', 'claude')
    store.settleCall('loop-1', id, {
      answers: { sources: scored(1) },
      failure: null,
      model: 'judge-1',
      usage: { costUsd: 0.01, quality: 'reported' }
    })
    expect(store.calls({ ...KEY, binding: rubricBinding(subject) })).toHaveLength(1)

    vi.resetModules()
    vi.doMock(module, async (importOriginal) => ({
      ...(await importOriginal<object>()),
      ...constant
    }))
    const updated = await import('./loop-rubric-store')
    vi.doUnmock(module)
    expect(store.calls({ ...KEY, binding: updated.rubricBinding(subject) })).toEqual([])
  })

  const subject: Parameters<typeof rubricBinding>[0] = {
    rubric: rubricOf(),
    requirements: 'Write a sourced brief',
    objectiveRevision: 1,
    scope: 'loop',
    input: 'tree:a',
    assessor: 'claude',
    artifacts: [{ id: 'brief', kind: 'text', text: 'shown', digest: 'd1', unavailable: null }]
  }
  const stricter = { ...SOURCES, anchors: [...SOURCES.anchors, { score: 2, observable: 'Two' }] }

  it.each<[string, Partial<typeof subject>]>([
    ['the rubric', { rubric: rubricOf([stricter]) }],
    ['the artifact selection', { artifacts: [] }],
    ['an artifact', { artifacts: subject.artifacts.map((entry) => ({ ...entry, digest: 'd2' })) }],
    ['the requirements', { requirements: 'Write a short brief' }],
    ['the objective revision', { objectiveRevision: 2 }],
    ['the scope', { scope: 'item:a#1' }],
    ['the workspace', { input: 'tree:b' }],
    ['the assessor', { assessor: 'codex' }]
  ])('changes with %s alone', (_name, change) => {
    expect(rubricBinding({ ...subject, ...change })).not.toBe(rubricBinding(subject))
  })
})
