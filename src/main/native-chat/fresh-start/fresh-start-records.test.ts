import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  closeTestJournalHostDatabase,
  closeTestJournalHostDatabases,
  openTestJournalHostDatabase
} from '../agent-session-journal/journal-host-database-test-support'
import { ALL_SPENT } from '../check-plan/check-plan-records'
import { FreshStartRecords, type StoredFreshStart } from './fresh-start-records'

let state: string
let records: FreshStartRecords

beforeEach(async () => {
  state = await mkdtemp(join(tmpdir(), 'quirky-fresh-start-records-'))
  records = new FreshStartRecords(() => openTestJournalHostDatabase(state))
})
afterEach(async () => {
  closeTestJournalHostDatabases()
  await rm(state, { recursive: true, force: true })
})

const start = (successorId: string): Omit<StoredFreshStart, 'state' | 'told' | 'isRepeat'> => ({
  parentId: 'parent',
  requestId: 'request',
  operationId: `press-${successorId}`,
  successorId,
  messageId: `message-${successorId}`,
  approval: {
    words: [{ id: 'request', kind: 'request', text: 'Fix the timeout.' }],
    olderMessages: 0,
    files: [],
    missing: [],
    changed: [],
    facts: ['Attempt 1 took 1 turn.'],
    claimed: [],
    passed: [],
    failures: {},
    input: null,
    spent: { ...ALL_SPENT, corrections: 1 },
    attempts: ['parent']
  }
})

it('keeps one start for a request, and what it was, after a restart', () => {
  records.begin(start('first'))
  records.markStarted('first')
  closeTestJournalHostDatabase(state)
  expect(records.ofRequest('parent', 'request')).toEqual({
    ...start('first'),
    state: 'started',
    told: false,
    isRepeat: false
  })
  expect(records.replacedRequest('parent')).toBe('request')
  expect(records.untold('parent')).toHaveLength(1)
})

it('replaces no request before the new chat exists, and can take the start back until then', () => {
  records.begin(start('first'))
  expect(records.replacedRequest('parent')).toBeNull()
  records.drop('first')
  expect(records.ofRequest('parent', 'request')).toBeNull()

  records.begin(start('second'))
  records.markStarted('second')
  records.drop('second')
  expect(records.ofRequest('parent', 'request')?.state).toBe('started')
})

it('forgets the words of a deleted chat but not that its request was started', () => {
  records.begin(start('first'))
  records.markStarted('first')
  records.forget('first')
  const left = records.ofRequest('parent', 'request')
  expect(left).toMatchObject({ state: 'gone', approval: { words: [], spent: { corrections: 1 } } })
  expect(records.replacedRequest('parent')).toBe('request')
  records.forget('parent')
  expect(records.ofRequest('parent', 'request')).toBeNull()
})

it('knows that a request was started before in a chat that is gone, however far the next start got', () => {
  records.begin(start('first'))
  records.markStarted('first')
  records.forget('first')
  for (const successor of ['second', 'third']) {
    records.begin(start(successor))
    closeTestJournalHostDatabase(state)
    expect(records.ofRequest('parent', 'request')).toMatchObject({
      successorId: successor,
      state: 'preparing',
      isRepeat: true
    })
    expect(records.replacedRequest('parent')).toBe('request')
  }
})

it('keeps what a chat was given when only the one it came from is deleted', () => {
  records.begin(start('first'))
  records.markStarted('first')
  records.forget('parent')
  expect(records.ofSuccessor('first')?.approval.words).toHaveLength(1)
  records.forget('first')
  expect(records.ofSuccessor('first')).toBeNull()
})
