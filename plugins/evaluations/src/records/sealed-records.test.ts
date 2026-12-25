import { afterEach, beforeEach, expect, it } from 'vitest'
import { openDatasetFixture, smallCase } from '../contracts/dataset-fixture'
import { EvaluatorVault } from '../dataset/evaluator-vault'
import type { StateKey } from './evaluation-records'
import { openRecords } from './sealed-records'

const PROJECT = 'project:shop'
const [DIGEST, OTHER_DIGEST] = ['a'.repeat(64), 'b'.repeat(64)]
const key: StateKey = { projectKey: PROJECT, kind: 'experiment', stateId: 'exp-1' }
const verdict = { label: 'clean-control', score: 0.973 }

let datasets: Awaited<ReturnType<typeof openDatasetFixture>>
beforeEach(async () => {
  datasets = await openDatasetFixture()
})
afterEach(() => datasets.db.close())

function store(records: ReturnType<typeof openRecords>) {
  records.putDocument(PROJECT, 'verdict', DIGEST, verdict, 1)
  records.openState(key, { documentDigest: DIGEST, state: verdict, at: 1 })
  records.addSend({
    key,
    operationId: 'send-1',
    kind: 'trial',
    subjectId: 'trial-1',
    request: verdict,
    at: 1,
    dueAt: 2
  })
  records.moveSend(PROJECT, 'send-1', 'unknown', { status: 'closed', reply: verdict })
}

it('keeps labels and scores out of every row of a project with private cases', () => {
  datasets.admit(smallCase('sum', 'defect'))
  const records = openRecords(datasets.db, datasets.vault)
  store(records)
  const rows = ['evaluation_documents', 'evaluation_states', 'evaluation_sends']
    .flatMap((table) => datasets.db.db.prepare(`SELECT * FROM ${table}`).all())
    .map((row) => JSON.stringify(row))
  expect(rows).toHaveLength(3)
  expect(rows.join()).not.toMatch(/clean-control|0\.973/)

  expect(records.document(PROJECT, 'verdict', DIGEST)).toEqual(verdict)
  expect(records.state(key)?.state).toEqual(verdict)
  expect(records.sends(key)).toMatchObject([{ request: verdict, reply: verdict }])
})

it('accepts an equal repeat although sealing gives other bytes each time', () => {
  datasets.admit(smallCase('sum', 'defect'))
  const records = openRecords(datasets.db, datasets.vault)
  records.putDocument(PROJECT, 'verdict', DIGEST, verdict, 1)
  records.putDocument(PROJECT, 'verdict', DIGEST, { ...verdict }, 2)
  expect(() =>
    records.putDocument(PROJECT, 'verdict', DIGEST, { ...verdict, score: 1 }, 3)
  ).toThrow('document_conflict')
})

it('does not open a result that was moved to another row', () => {
  datasets.admit(smallCase('sum', 'defect'))
  const records = openRecords(datasets.db, datasets.vault)
  records.putDocument(PROJECT, 'verdict', DIGEST, verdict, 1)
  records.putDocument(PROJECT, 'verdict', OTHER_DIGEST, { label: 'defect' }, 1)
  datasets.db.db.exec(`UPDATE evaluation_documents SET document_json =
    (SELECT document_json FROM evaluation_documents WHERE digest = '${DIGEST}')`)
  expect(() => records.document(PROJECT, 'verdict', OTHER_DIGEST)).toThrow('vault_unavailable')
})

it('does not open a state, request or reply that was moved to another row or column', () => {
  datasets.admit(smallCase('sum', 'defect'))
  const records = openRecords(datasets.db, datasets.vault)
  store(records)
  const otherKey = { ...key, stateId: 'exp-2' }
  records.openState(otherKey, { documentDigest: null, state: { label: 'defect' }, at: 1 })
  datasets.db.db.exec(`UPDATE evaluation_states SET state_json =
    (SELECT state_json FROM evaluation_states WHERE state_id = 'exp-1')`)
  expect(() => records.state(otherKey)).toThrow('vault_unavailable')

  const second = { key, kind: 'trial', subjectId: 'trial-2', request: { label: 'defect' } }
  records.addSend({ ...second, operationId: 'send-2', at: 1, dueAt: 2 })
  records.moveSend(PROJECT, 'send-2', 'unknown', { status: 'closed', reply: { score: 0 } })
  const move = (column: string, from: string) => {
    datasets.db.db.exec('SAVEPOINT moved')
    datasets.db.db.exec(`UPDATE evaluation_sends SET ${column} = (${from})
      WHERE operation_id = 'send-2'`)
    expect(() => records.sends(key)).toThrow('vault_unavailable')
    datasets.db.db.exec('ROLLBACK TO moved')
  }
  move('request_json', "SELECT request_json FROM evaluation_sends WHERE operation_id = 'send-1'")
  move('reply_json', "SELECT reply_json FROM evaluation_sends WHERE operation_id = 'send-1'")
  move('reply_json', "SELECT request_json FROM evaluation_sends WHERE operation_id = 'send-2'")
  expect(records.sends(key)).toHaveLength(2)
})

it('records without a key only while every case is a public sample', async () => {
  const records = openRecords(datasets.db, await EvaluatorVault.open(undefined, false))
  records.putDocument(PROJECT, 'plan', DIGEST, { trials: 1 }, 1)
  datasets.admit(smallCase('sum', 'defect'))
  expect(() => records.putDocument(PROJECT, 'plan', OTHER_DIGEST, verdict, 1)).toThrow(
    'vault_unavailable'
  )
  expect(records.document(PROJECT, 'plan', DIGEST)).toEqual({ trials: 1 })
})
