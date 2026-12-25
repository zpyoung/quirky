import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { KeptOutput } from '../../../shared/harness-bridge/shorter-output-contract'
import {
  closeTestJournalHostDatabase,
  closeTestJournalHostDatabases,
  openTestJournalHostDatabase
} from '../../native-chat/agent-session-journal/journal-host-database-test-support'
import { createStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/structured-agent-session-logger'
import { KEPT_OUTPUT_SWEEP_MS, startKeptOutputSweeps } from './kept-output-sweep'
import { KEPT_OUTPUT_BOUNDS, KeptOutputs } from './kept-outputs'

const CHAT = { session: 'chat-1', workspace: 'folder-1' }
const FIRST = '1111111111111111'
const SECOND = '2222222222222222'
const THIRD = '3333333333333333'

let stateDirectory: string
let now: number
const open = (bounds: Partial<typeof KEPT_OUTPUT_BOUNDS> = {}): KeptOutputs =>
  new KeptOutputs(
    () => openTestJournalHostDatabase(stateDirectory),
    () => now,
    { ...KEPT_OUTPUT_BOUNDS, ...bounds }
  )
const digest = (text: string): string => createHash('sha256').update(text).digest('hex')
const output = (operation: string, text: string, more: Partial<KeptOutput> = {}): KeptOutput => ({
  operation,
  tool: 'read',
  path: 'src/a.ts',
  revision: digest(text),
  supersededBy: null,
  text,
  ...more
})
const numbered = (from: number, to: number): string =>
  Array.from({ length: to - from + 1 }, (_, at) => `line ${from + at}`).join('\n')

beforeEach(() => {
  stateDirectory = mkdtempSync(join(tmpdir(), 'kept-outputs-'))
  now = 1_800_000_000_000
})
afterEach(() => {
  vi.useRealTimers()
  closeTestJournalHostDatabases()
  rmSync(stateDirectory, { recursive: true, force: true })
})

it('gives back exactly the lines asked for, by operation or by file and revision', () => {
  const kept = open()
  const older = output(FIRST, numbered(1, 500), { supersededBy: digest('newer') })
  expect(kept.keep(CHAT, older)).toBe(true)
  expect(kept.keep(CHAT, output(SECOND, 'the newest kept'))).toBe(true)
  closeTestJournalHostDatabase(stateDirectory)

  const lines = { from: 40, to: 42 }
  const expected = { state: 'kept', operation: FIRST, text: numbered(40, 42), lines: 500, ...lines }
  expect(open().recall(CHAT, { operation: FIRST, ...lines })).toMatchObject(expected)
  expect(
    open().recall(CHAT, { path: 'src/a.ts', revision: older.revision.slice(0, 12), ...lines })
  ).toMatchObject({ ...expected, supersededBy: digest('newer') })
  expect(open().recall(CHAT, { path: 'src/a.ts' })).toMatchObject({
    operation: SECOND,
    supersededBy: null
  })
  expect(open().recall(CHAT, { operation: FIRST, from: 501 })).toMatchObject({
    from: 501,
    to: 500,
    text: ''
  })
})

it('stops an answer at a whole line and says where', () => {
  const kept = open()
  const text = Array.from({ length: 30 }, () => 'é'.repeat(4_000)).join('\n')
  kept.keep(CHAT, output(FIRST, text))
  const answer = kept.recall(CHAT, { operation: FIRST, from: 1, to: 30 })
  expect(answer).toMatchObject({ from: 1, to: 3, lines: 30 })
  expect(Object(answer).text.split('\n')).toHaveLength(3)
})

it('answers only the chat and workspace that kept an output', () => {
  const kept = open()
  kept.keep(CHAT, output(FIRST, 'mine'))
  for (const other of [
    { ...CHAT, session: 'chat-2' },
    { ...CHAT, workspace: 'folder-2' }
  ]) {
    expect(kept.recall(other, { operation: FIRST })).toEqual({ state: 'unknown' })
    expect(kept.recall(other, { path: 'src/a.ts' })).toEqual({ state: 'unknown' })
    expect(kept.recall(other, {})).toEqual({ state: 'list', outputs: [] })
  }
  kept.forget(CHAT.session)
  expect(kept.recall(CHAT, { operation: FIRST })).toEqual({ state: 'unknown' })
})

it('calls an output expired once it is a week old', () => {
  const kept = open()
  kept.keep(CHAT, output(FIRST, 'old'))
  now += KEPT_OUTPUT_BOUNDS.ageMs
  expect(kept.recall(CHAT, { operation: FIRST })).toEqual({
    state: 'expired',
    operation: FIRST,
    tool: 'read',
    path: 'src/a.ts',
    revision: digest('old')
  })
})

it('drops the text of a week-old output though nothing is kept or read any more', () => {
  vi.useFakeTimers()
  const database = openTestJournalHostDatabase(stateDirectory)
  const texts = () =>
    database.db.prepare('SELECT operation FROM journal_kept_outputs WHERE text IS NOT NULL').all()
  const stop = startKeptOutputSweeps(database, createStructuredAgentSessionLogger())
  const kept = new KeptOutputs(() => database)
  kept.keep(CHAT, output(FIRST, 'old'))
  vi.advanceTimersByTime(KEPT_OUTPUT_SWEEP_MS * 2)
  kept.keep(CHAT, output(SECOND, 'newer'))
  vi.advanceTimersByTime(KEPT_OUTPUT_BOUNDS.ageMs - KEPT_OUTPUT_SWEEP_MS * 2)
  expect(texts()).toMatchObject([{ operation: SECOND }])
  stop()
  vi.advanceTimersByTime(KEPT_OUTPUT_BOUNDS.ageMs)
  expect(texts()).toMatchObject([{ operation: SECOND }])
})

it('lets the oldest go when a chat or the host has too much', () => {
  const kept = open({ chatCharacters: 25, hostCharacters: 35 })
  const text = 'ten chars!'
  for (const operation of [FIRST, SECOND, THIRD]) {
    kept.keep(CHAT, output(operation, text))
  }
  const states = () =>
    [FIRST, SECOND, THIRD].map((operation) => kept.recall(CHAT, { operation }).state)
  expect(states()).toEqual(['expired', 'kept', 'kept'])
  const other = { ...CHAT, session: 'chat-2' }
  kept.keep(other, output(FIRST, text))
  expect(states()).toEqual(['expired', 'kept', 'kept'])
  kept.keep(other, output(SECOND, text))
  expect(states()).toEqual(['expired', 'expired', 'kept'])
})

it('forgets even the names of the oldest past a chat’s limit', () => {
  const kept = open({ chatRows: 2 })
  for (const operation of [FIRST, SECOND, THIRD]) {
    kept.keep(CHAT, output(operation, operation))
  }
  expect(kept.recall(CHAT, { operation: FIRST })).toEqual({ state: 'unknown' })
  expect(kept.recall(CHAT, { operation: SECOND })).toMatchObject({ state: 'kept' })
})

it('refuses what it could not give back as it was', () => {
  const kept = open()
  expect(kept.keep(CHAT, output(FIRST, 'text', { revision: digest('another') }))).toBe(false)
  expect(kept.keep(CHAT, output(FIRST, 'x'.repeat(8_001)))).toBe(false)
  expect(kept.keep(CHAT, output(FIRST, 'x\n'.repeat(140_000)))).toBe(false)
  expect(kept.recall(CHAT, {})).toEqual({ state: 'list', outputs: [] })
})

it('never shows a text that changed since it was kept', () => {
  const kept = open()
  kept.keep(CHAT, output(FIRST, 'as recorded'))
  openTestJournalHostDatabase(stateDirectory).db.exec(
    "UPDATE journal_kept_outputs SET text = 'tampered'"
  )
  expect(() => kept.recall(CHAT, { operation: FIRST })).toThrow('no longer matches')
})
