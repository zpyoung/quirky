import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  closeTestJournalHostDatabase,
  closeTestJournalHostDatabases,
  openTestJournalHostDatabase
} from '../../native-chat/agent-session-journal/journal-host-database-test-support'
import { EDIT_VERSION_BOUNDS, EditVersions } from './edit-versions'
import { HarnessBridgeRecords } from './harness-bridge-records'

const WORKSPACE = { id: 'folder-1', root: '1:2' }
let stateDirectory: string
let now: number
const database = () => openTestJournalHostDatabase(stateDirectory)
const open = (bounds: Partial<typeof EDIT_VERSION_BOUNDS> = {}) =>
  new EditVersions(database, () => (now += 1), { ...EDIT_VERSION_BOUNDS, ...bounds })

beforeEach(() => {
  stateDirectory = mkdtempSync(join(tmpdir(), 'edit-versions-'))
  now = 1_800_000_000_000
})
afterEach(() => {
  closeTestJournalHostDatabases()
  rmSync(stateDirectory, { recursive: true, force: true })
})

let calls = 0
function start(versions: EditVersions, session: string, turnId: string, path = 'a.txt') {
  calls += 1
  const callId = `call-${calls}`
  const edit = { callId, turnId, tool: 'edit', workspace: WORKSPACE, path } as const
  return { callId, row: versions.started(session, edit) }
}
function edit(
  versions: EditVersions,
  session: string,
  turnId: string,
  before: string | null,
  after: string,
  path?: string
): string {
  const { callId, row } = start(versions, session, turnId, path)
  const from = before === null ? null : Buffer.from(before)
  expect(versions.proven(session, [{ row, before: from, after: Buffer.from(after) }])).toBe(true)
  return callId
}
const states = (versions: EditVersions, session: string, turnId: string) =>
  versions.ofTurn(session, turnId).map((file) => [file.path, file.state])
const count = (table: string) =>
  Number(database().db.prepare(`SELECT COUNT(*) AS held FROM ${table}`).get()?.held)

it('gives back the exact versions after a restart, and says who else changed the file', () => {
  const versions = open()
  const first = edit(versions, 'chat-1', 'turn-1', null, 'one')
  const second = edit(versions, 'chat-1', 'turn-1', 'one', 'two')
  closeTestJournalHostDatabase(stateDirectory)

  const [file] = open().ofTurn('chat-1', 'turn-1')
  expect(file).toEqual({
    path: 'a.txt',
    workspace: WORKSPACE,
    state: 'proven',
    edits: [
      { callId: first, tool: 'edit', before: null, after: Buffer.from('one') },
      { callId: second, tool: 'edit', before: Buffer.from('one'), after: Buffer.from('two') }
    ],
    othersBetween: false
  })
  edit(versions, 'chat-1', 'turn-1', 'two, and a person', 'three, and a person')
  expect(open().ofTurn('chat-1', 'turn-1')).toMatchObject([
    { state: 'proven', othersBetween: true }
  ])
})

it('counts a call that Quirky never saw the end of as a missing version', () => {
  const versions = open()
  edit(versions, 'chat-1', 'turn-1', null, 'one')
  start(versions, 'chat-1', 'turn-1')
  edit(versions, 'chat-1', 'turn-1', null, 'other', 'b.txt')
  expect(versions.ofTurn('chat-1', 'turn-1')).toMatchObject([
    { path: 'a.txt', state: 'review-only', reason: 'no-version' },
    { path: 'b.txt', state: 'proven' }
  ])
})

it('drops whole turns, oldest first, past a chat’s turns or size, and says they are gone', () => {
  const versions = open({ chatTurns: 2, chatBytes: 8 })
  edit(versions, 'chat-1', 'turn-1', null, 'a')
  edit(versions, 'chat-1', 'turn-2', null, 'bb', 'b.txt')
  edit(versions, 'chat-1', 'turn-2', null, 'bb', 'c.txt')
  edit(versions, 'chat-1', 'turn-3', null, 'ccc')
  expect(states(versions, 'chat-1', 'turn-1')).toEqual([['a.txt', 'expired']])
  expect(states(versions, 'chat-1', 'turn-2')).toEqual([
    ['b.txt', 'proven'],
    ['c.txt', 'proven']
  ])
  edit(versions, 'chat-1', 'turn-3', 'ccc', 'dddd')
  expect(states(versions, 'chat-1', 'turn-2')).toEqual([
    ['b.txt', 'expired'],
    ['c.txt', 'expired']
  ])
  expect(states(versions, 'chat-1', 'turn-3')).toEqual([['a.txt', 'proven']])
  expect(count('journal_edit_contents')).toBe(2)
})

it('takes from the oldest turn of any chat when the host has too much', () => {
  const versions = open({ hostBytes: 8 })
  edit(versions, 'chat-1', 'turn-1', null, 'aaaa')
  edit(versions, 'chat-2', 'turn-1', null, 'bbbb')
  edit(versions, 'chat-1', 'turn-2', null, 'cccc')
  expect(states(versions, 'chat-1', 'turn-1')).toEqual([['a.txt', 'expired']])
  expect(states(versions, 'chat-2', 'turn-1')).toEqual([['a.txt', 'proven']])
  expect(states(versions, 'chat-1', 'turn-2')).toEqual([['a.txt', 'proven']])
})

it('forgets the oldest turns altogether past a chat’s rows', () => {
  const versions = open({ chatRows: 2 })
  edit(versions, 'chat-1', 'turn-1', null, 'one')
  edit(versions, 'chat-1', 'turn-2', null, 'two')
  start(versions, 'chat-1', 'turn-3')
  expect(versions.ofTurn('chat-1', 'turn-1')).toEqual([])
  expect(count('journal_edit_versions')).toBe(2)
  expect(count('journal_edit_contents')).toBe(1)
})

it('never gives back contents that changed since they were saved', () => {
  const versions = open()
  edit(versions, 'chat-1', 'turn-1', null, 'one')
  database().db.prepare('UPDATE journal_edit_contents SET bytes=?').run(Buffer.from('two'))
  expect(versions.ofTurn('chat-1', 'turn-1')).toMatchObject([
    { state: 'review-only', reason: 'no-version' }
  ])
})

it('goes with its chat, and leaves the same contents of another chat alone', () => {
  const records = new HarnessBridgeRecords(database)
  edit(records.editVersions, 'chat-1', 'turn-1', null, 'same')
  edit(records.editVersions, 'chat-2', 'turn-1', null, 'same')
  records.forget('chat-1')
  expect(records.editVersions.ofTurn('chat-1', 'turn-1')).toEqual([])
  expect(states(records.editVersions, 'chat-2', 'turn-1')).toEqual([['a.txt', 'proven']])
  expect(count('journal_edit_contents')).toBe(1)
})

it('stores no contents for a call whose row is gone', () => {
  const records = new HarnessBridgeRecords(database)
  const { row } = start(records.editVersions, 'chat-1', 'turn-1')
  records.forget('chat-1')
  const step = { row, before: Buffer.from('one'), after: Buffer.from('two') }
  expect(records.editVersions.proven('chat-1', [step])).toBe(false)
  expect(count('journal_edit_contents')).toBe(0)
})

it('keeps calls with the same id in two turns apart', () => {
  const versions = open()
  const again = { callId: 'edit:0', tool: 'edit', workspace: WORKSPACE, path: 'a.txt' } as const
  const row = versions.started('chat-1', { ...again, turnId: 'turn-1' })
  versions.started('chat-1', { ...again, turnId: 'turn-2' })
  versions.proven('chat-1', [{ row, before: null, after: Buffer.from('one') }])
  expect(states(versions, 'chat-1', 'turn-1')).toEqual([['a.txt', 'proven']])
  expect(states(versions, 'chat-1', 'turn-2')).toEqual([['a.txt', 'review-only']])
})
