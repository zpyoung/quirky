import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { EvaluationsDb } from '../store/evaluations-db'
import type { EvaluationRecords, NewSend, StateKey } from './evaluation-records'
import { readableRecords } from './readable-records.fixture'

const PROJECT = 'repo:one'
const OTHER = 'repo:two'
const DIGEST = 'a'.repeat(64)

let db: EvaluationsDb
let records: EvaluationRecords

const experiment = (projectKey = PROJECT, stateId = 'exp-1'): StateKey => ({
  projectKey,
  kind: 'experiment',
  stateId
})

const trialSend = (key = experiment(), operationId = 'evaluations:trial-1:a1'): NewSend => ({
  key,
  operationId,
  kind: 'trial',
  subjectId: 'trial-1',
  request: { operationId, expiresAt: 300 },
  at: 1,
  dueAt: 61
})

function fillProject(projectKey: string) {
  const key = experiment(projectKey)
  records.putDocument(projectKey, 'plan', DIGEST, { id: projectKey }, 1)
  records.openState(key, { documentDigest: DIGEST, state: { trials: 1 }, at: 1 })
  records.addSend(trialSend(key))
}

const contents = (projectKey: string) => ({
  document: records.document(projectKey, 'plan', DIGEST),
  state: records.state(experiment(projectKey)),
  sends: records.sends(experiment(projectKey))
})

beforeEach(() => {
  db = new EvaluationsDb(null)
  records = readableRecords(db)
})
afterEach(() => db.close())

describe('documents', () => {
  it('accepts an equal repeat and refuses other content under the same digest', () => {
    records.putDocument(PROJECT, 'verdict', DIGEST, { outcome: 'eligible', samples: 4 }, 1)
    records.putDocument(PROJECT, 'verdict', DIGEST, { samples: 4, outcome: 'eligible' }, 2)
    expect(() =>
      records.putDocument(PROJECT, 'verdict', DIGEST, { outcome: 'rejected', samples: 4 }, 3)
    ).toThrow('document_conflict')

    expect(records.document(PROJECT, 'verdict', DIGEST)).toEqual({
      outcome: 'eligible',
      samples: 4
    })
    expect(records.document(PROJECT, 'plan', DIGEST)).toBeNull()
    expect(records.document(OTHER, 'verdict', DIGEST)).toBeNull()
  })

  it('refuses a value that JSON would quietly turn into another one', () => {
    for (const limit of [Infinity, Number.NaN, undefined]) {
      expect(() => records.putDocument(PROJECT, 'plan', DIGEST, { limit }, 1)).toThrow(
        'canonical_json_unsupported_value'
      )
    }
    expect(records.document(PROJECT, 'plan', DIGEST)).toBeNull()
  })
})

describe('states', () => {
  it('keeps the stored state when it is opened again', () => {
    const key = experiment()
    expect(records.openState(key, { documentDigest: DIGEST, state: { spent: 0 }, at: 1 })).toBe(
      true
    )
    records.saveState(key, 1, { state: { spent: 5 }, isOpen: true, at: 2 })

    expect(records.openState(key, { documentDigest: null, state: { spent: 0 }, at: 3 })).toBe(false)
    expect(records.state(key)).toEqual({
      documentDigest: DIGEST,
      revision: 2,
      isOpen: true,
      state: { spent: 5 },
      createdAt: 1,
      updatedAt: 2
    })
  })

  it('refuses a save from a stale revision, or of a state that is gone', () => {
    const key = experiment()
    records.openState(key, { documentDigest: null, state: { spent: 0 }, at: 1 })
    records.saveState(key, 1, { state: { spent: 5 }, isOpen: true, at: 2 })

    const stale = { state: { spent: 0 }, isOpen: true, at: 3 }
    expect(() => records.saveState(key, 1, stale)).toThrow('state_changed')
    expect(records.state(key)).toMatchObject({ revision: 2, state: { spent: 5 } })
    expect(() => records.saveState(experiment(OTHER), 1, stale)).toThrow('state_changed')
  })

  it('lists only the open states of one project and kind', () => {
    const input = { documentDigest: null, state: {}, at: 1 }
    const [open, closed] = [experiment(), experiment(PROJECT, 'exp-2')]
    for (const key of [open, closed, experiment(OTHER), { ...open, kind: 'search' }]) {
      records.openState(key, input)
    }
    records.saveState(closed, 1, { state: {}, isOpen: false, at: 2 })
    expect(records.openStates(PROJECT, 'experiment')).toEqual([open])
  })

  it('lists closed states newest first, and removes one only when nothing it sent is open', () => {
    const [first, second] = [experiment(), experiment(PROJECT, 'exp-2')]
    for (const [index, key] of [first, second].entries()) {
      records.openState(key, { documentDigest: null, state: {}, at: 1 })
      records.saveState(key, 1, { state: {}, isOpen: false, at: 2 + index })
    }
    expect(records.closedStates(PROJECT, 'experiment')).toEqual([second, first])

    const send = trialSend(first)
    records.addSend(send)
    expect(() => records.transaction(() => records.removeState(first))).toThrow('work_outstanding')
    records.moveSend(PROJECT, send.operationId, 'unknown', { status: 'closed' })
    records.transaction(() => records.removeState(first))
    expect(records.closedStates(PROJECT, 'experiment')).toEqual([second])
    expect(records.sends(first)).toEqual([])
  })
})

describe('sends', () => {
  it('starts as unknown and never accepts its operation ID twice', () => {
    const send = trialSend()
    records.addSend(send)
    const moved = records.moveSend(PROJECT, send.operationId, 'unknown', { status: 'closed' })
    expect(moved).toBe(true)
    expect(() => records.addSend({ ...send, key: experiment(PROJECT, 'exp-2') })).toThrow('UNIQUE')

    expect(records.sends(send.key)).toEqual([
      {
        key: send.key,
        operationId: send.operationId,
        kind: 'trial',
        subjectId: 'trial-1',
        status: 'closed',
        request: send.request,
        reference: null,
        reply: null,
        createdAt: 1,
        dueAt: 61,
        failures: 0
      }
    ])
  })

  it('ignores a late answer and keeps the run ID through later changes', () => {
    const { key, operationId } = trialSend()
    records.addSend(trialSend())
    const move = records.moveSend.bind(records, PROJECT, operationId)

    expect(move('unknown', { status: 'unknown', dueAt: 71, failures: 1 })).toBe(true)
    expect(move('unknown', { status: 'running', reference: 'run-1', reply: { ok: true } })).toBe(
      true
    )
    expect(move('unknown', { status: 'closed', reply: { ok: false } })).toBe(false)
    expect(move('running', { status: 'stopping' })).toBe(true)
    expect(records.moveSend(OTHER, operationId, 'stopping', { status: 'closed' })).toBe(false)

    expect(records.sends(key)).toMatchObject([
      { status: 'stopping', reference: 'run-1', reply: { ok: true }, dueAt: 71, failures: 1 }
    ])
  })
})

it('rolls back the document, state and send together when a step throws', () => {
  const key = experiment()
  records.openState(key, { documentDigest: null, state: { spent: 0 }, at: 1 })
  expect(() =>
    records.transaction(() => {
      records.putDocument(PROJECT, 'verdict', DIGEST, { outcome: 'eligible' }, 2)
      records.saveState(key, 1, { state: { spent: 5 }, isOpen: false, at: 2 })
      records.addSend(trialSend())
      throw new Error('crashed')
    })
  ).toThrow('crashed')

  expect(records.document(PROJECT, 'verdict', DIGEST)).toBeNull()
  expect(records.state(key)).toMatchObject({ revision: 1, isOpen: true, state: { spent: 0 } })
  expect(records.sends(key)).toEqual([])
})

describe('deleting a project', () => {
  const remove = (isForced: boolean) =>
    records.transaction(() => records.deleteProject(PROJECT, isForced))

  it('refuses until every send is closed, and leaves other projects alone', () => {
    fillProject(PROJECT)
    fillProject(OTHER)
    const [mine, theirs] = [contents(PROJECT), contents(OTHER)]
    const { operationId } = trialSend()

    expect(() => remove(false)).toThrow('work_outstanding')
    records.moveSend(PROJECT, operationId, 'unknown', { status: 'stopping', reference: 'run-1' })
    expect(() => remove(false)).toThrow('work_outstanding')
    expect(contents(PROJECT)).toMatchObject({ document: mine.document, state: mine.state })

    records.moveSend(PROJECT, operationId, 'stopping', { status: 'closed' })
    remove(false)
    expect(contents(PROJECT)).toEqual({ document: null, state: null, sends: [] })
    expect(contents(OTHER)).toEqual(theirs)
  })

  it('deletes unfinished work when a person forces it', () => {
    fillProject(PROJECT)
    remove(true)
    expect(contents(PROJECT)).toEqual({ document: null, state: null, sends: [] })
  })
})
