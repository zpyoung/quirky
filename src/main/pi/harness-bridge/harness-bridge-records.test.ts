import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  closeTestJournalHostDatabase,
  closeTestJournalHostDatabases,
  openTestJournalHostDatabase
} from '../../native-chat/agent-session-journal/journal-host-database-test-support'
import { HarnessBridgeRecords } from './harness-bridge-records'

const EVENT = {
  id: 'event-1',
  module: 'run-summary',
  name: 'run-finished',
  turnId: 'turn-1',
  payload: { toolCalls: 1 }
}
const COMMAND = { id: 'command-1', module: 'run-summary', name: 'show-totals', params: { runs: 1 } }

let stateDirectory: string
const openRecords = (): HarnessBridgeRecords =>
  new HarnessBridgeRecords(() => openTestJournalHostDatabase(stateDirectory))

beforeEach(() => {
  stateDirectory = mkdtempSync(join(tmpdir(), 'harness-records-'))
})
afterEach(() => {
  closeTestJournalHostDatabases()
  rmSync(stateDirectory, { recursive: true, force: true })
})

it('knows a repeated event and an unanswered command after a restart', () => {
  const before = openRecords()
  expect(before.addEvent('chat-1', EVENT)).toBe('stored')
  before.addCommand('chat-1', COMMAND)
  closeTestJournalHostDatabase(stateDirectory)

  const after = openRecords()
  expect(after.addEvent('chat-1', EVENT)).toBe('duplicate')
  expect(after.addEvent('chat-1', { ...EVENT, turnId: 'turn-2' })).toBe('conflict')
  expect(after.eventPayloads('chat-1', 'run-summary', 'run-finished')).toEqual([EVENT.payload])
  expect(after.unconfirmedCommands('chat-1')).toEqual([COMMAND])
  expect(after.settleCommand('chat-1', COMMAND.id)).toBe(true)
  expect(after.settleCommand('chat-1', COMMAND.id)).toBe(false)
  expect(after.unconfirmedCommands('chat-1')).toEqual([])
})

it('keeps only the newest events of a kind when asked to, for one chat at a time', () => {
  const records = openRecords()
  const add = (chat: string, id: number) =>
    records.addEvent(chat, { ...EVENT, id: `event-${id}`, payload: { toolCalls: id } }, 2)
  add('chat-2', 0)
  for (const id of [1, 2, 3]) {
    add('chat-1', id)
  }
  expect(records.eventPayloads('chat-1', 'run-summary', 'run-finished')).toEqual([
    { toolCalls: 2 },
    { toolCalls: 3 }
  ])
  expect(records.eventPayloads('chat-2', 'run-summary', 'run-finished')).toHaveLength(1)
})

it('keeps what a host module remembers after a restart, as it was first written', () => {
  const before = openRecords()
  before.remember('chat-1', 'present', 'asked', 'view-1', { title: 'Plan' })
  before.remember('chat-1', 'present', 'asked', 'view-1', { title: 'Another plan' })
  before.remember('chat-2', 'present', 'asked', 'view-2', { title: 'Theirs' })
  closeTestJournalHostDatabase(stateDirectory)

  expect(openRecords().eventPayloads('chat-1', 'present', 'asked')).toEqual([{ title: 'Plan' }])
})

it('keeps chats apart, and forgets only the one that was purged', () => {
  const records = openRecords()
  for (const chat of ['chat-1', 'chat-2']) {
    expect(records.addEvent(chat, EVENT)).toBe('stored')
    records.addCommand(chat, COMMAND)
  }
  records.settleCommand('chat-2', COMMAND.id)
  records.forget('chat-1')

  expect(records.eventPayloads('chat-1', 'run-summary', 'run-finished')).toEqual([])
  expect(records.unconfirmedCommands('chat-1')).toEqual([])
  expect(records.eventPayloads('chat-2', 'run-summary', 'run-finished')).toHaveLength(1)
})
