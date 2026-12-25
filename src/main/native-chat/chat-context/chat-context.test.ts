import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { ChatContextChange } from '../../../shared/chat-context/chat-context'
import {
  closeTestJournalHostDatabase,
  closeTestJournalHostDatabases,
  openTestJournalHostDatabase
} from '../agent-session-journal/journal-host-database-test-support'
import { ChatContext } from './chat-context'

const CHAT = { session: 'chat-1', workspace: 'folder-1' }
const FORK = { session: 'chat-2', workspace: 'folder-1' }
const ELSEWHERE = { session: 'chat-3', workspace: 'folder-2' }

let stateDirectory: string
let chats: ChatContext

beforeEach(() => {
  stateDirectory = mkdtempSync(join(tmpdir(), 'chat-context-'))
  chats = new ChatContext(() => openTestJournalHostDatabase(stateDirectory))
})
afterEach(() => {
  closeTestJournalHostDatabases()
  rmSync(stateDirectory, { recursive: true, force: true })
})

const pin = (
  id: string,
  text: string,
  more: Partial<Extract<ChatContextChange, { kind: 'pin' }>> = {}
): ChatContextChange => ({
  kind: 'pin',
  id,
  text,
  scope: 'chat',
  section: 'working',
  required: false,
  ...more
})
const goal = (id: string, text: string | null): ChatContextChange => ({ kind: 'goal', id, text })
const effective = (keys = CHAT) =>
  chats.effective(keys, { windowTokens: null, conversationTokens: null })
const included = (keys = CHAT) =>
  effective(keys)
    .entries.filter((entry) => entry.included)
    .map(({ id }) => id)

it('applies each pin where its scope reaches, after a restart too', () => {
  chats.change(CHAT, goal('goal-1', 'ship it'))
  chats.change(CHAT, pin('everywhere', 'one', { scope: 'workspace' }))
  chats.change(CHAT, pin('goal-only', 'two', { scope: 'objective' }))
  chats.change(CHAT, pin('here', 'three'))
  closeTestJournalHostDatabase(stateDirectory)

  expect(included()).toEqual(['goal-1', 'everywhere', 'goal-only', 'here'])
  expect(included(FORK)).toEqual(['everywhere'])
  expect(included(ELSEWHERE)).toEqual([])
})

it('makes a change that is sent twice once', () => {
  chats.change(CHAT, pin('one', 'first words'))
  const before = effective()
  expect(chats.change(CHAT, pin('one', 'first words'))).toBeNull()
  expect(effective()).toEqual(before)
  chats.change(CHAT, { kind: 'unpin', id: 'one', revision: '1' })
  expect(chats.change(CHAT, { kind: 'unpin', id: 'one', revision: '1' })).toBeNull()
  expect(effective().text).toBeNull()
})

it('leaves a pin alone that changed since the person saw it', () => {
  chats.change(CHAT, pin('one', 'old words'))
  const revise = { kind: 'revise', id: 'one', revision: '1', required: true } as const
  expect(chats.change(CHAT, { ...revise, text: 'new words' })).toBeNull()
  expect(chats.change(CHAT, { ...revise, text: 'late words' })).toBe('changed')
  expect(chats.change(CHAT, { kind: 'unpin', id: 'one', revision: '1' })).toBe('changed')
  expect(effective().text).toContain('new words')
})

it('never brings a replaced goal or its pins back', () => {
  chats.change(CHAT, goal('goal-1', 'the old plan'))
  chats.change(CHAT, pin('for-old', 'only for the old plan', { scope: 'objective' }))
  chats.change(CHAT, goal('goal-2', 'the new plan'))
  chats.change(CHAT, goal('goal-1', 'the old plan'))
  expect(included()).toEqual(['goal-2'])
  expect(effective().entries.find(({ id }) => id === 'goal-1')?.reason).toBe('superseded')

  chats.change(CHAT, goal('goal-3', null))
  expect(effective().text).toBeNull()
  expect(chats.change(CHAT, pin('lost', 'text', { scope: 'objective' }))).toBe('no-goal')
})

it('gives a fork its own copies, without what was replaced or only suggested', () => {
  chats.change(CHAT, goal('goal-1', 'the old plan'))
  chats.change(CHAT, goal('goal-2', 'the plan'))
  chats.change(CHAT, pin('here', 'words'))
  chats.change(CHAT, pin('idea', 'an idea'), { suggest: true })
  chats.carry(CHAT.session, FORK.session)
  chats.carry(CHAT.session, FORK.session)
  expect(effective(FORK).entries.map(({ id }) => id)).toEqual(['goal-2', 'here'])

  chats.change(FORK, { kind: 'unpin', id: 'here', revision: '1' })
  expect(included()).toEqual(['goal-2', 'here'])
  chats.forget(FORK.session)
  expect(included(FORK)).toEqual([])
  expect(included()).toEqual(['goal-2', 'here'])
})

it('lets an agent only suggest, and counts its suggestions apart from the person’s pins', () => {
  const long = (id: string) => pin(id, `${id} ${'x'.repeat(3_900)}`, { required: true })
  expect(chats.change(CHAT, long('idea-1'), { suggest: true })).toBeNull()
  expect(chats.change(CHAT, long('idea-2'), { suggest: true })).toBeNull()
  expect(chats.change(CHAT, long('idea-3'), { suggest: true })).toBe('scope-full')
  expect(chats.change(CHAT, goal('goal-1', 'mine'), { suggest: true })).toBe('changed')
  expect(effective().text).toBeNull()

  expect(chats.change(CHAT, long('mine-1'))).toBeNull()
  expect(included()).toEqual(['mine-1'])
})

it('refuses what looks like a credential, wherever it stands', () => {
  const secret = `ghp_${'a1B2'.repeat(9)}`
  expect(chats.change(CHAT, pin('one', `token: ${secret}`))).toBe('looks-like-credential')
  expect(chats.change(CHAT, goal('goal-1', `use ${secret}`))).toBe('looks-like-credential')
  expect(chats.change(CHAT, pin('two', 'fine', { source: { label: `see ${secret}` } }))).toBe(
    'looks-like-credential'
  )
  expect(effective().entries).toEqual([])
})

it('refuses to answer rather than show nothing when the rows can’t be read', () => {
  const database = openTestJournalHostDatabase(stateDirectory)
  const broken = new ChatContext(() => database)
  database.close()
  expect(() => broken.effective(CHAT, { windowTokens: null, conversationTokens: null })).toThrow()
  expect(broken.change(CHAT, pin('one', 'words'))).toBe('unavailable')
})

it('shows what the last checked request held, by revision', () => {
  chats.change(CHAT, pin('one', 'words'))
  const report = {
    at: 5,
    digest: effective().digest,
    copies: 1,
    stale: false,
    windowTokens: 100_000,
    conversationTokens: 10,
    entries: [{ id: 'one', revision: '1', count: 1 }],
    parts: { system: 1, tools: 1, conversation: 1, pinned: 1 },
    tools: 0,
    projectFiles: []
  }
  const inspect = (reports: unknown[]) =>
    chats.inspect(CHAT, { standing: { state: 'on' }, reports })
  expect(inspect([]).entries[0]?.sent).toBeNull()
  expect(inspect([report])).toMatchObject({
    entries: [{ sent: 1 }],
    nextDigest: report.digest,
    lastRequest: report
  })
  chats.change(CHAT, {
    kind: 'revise',
    id: 'one',
    revision: '1',
    text: 'other words',
    required: false
  })
  const after = inspect([report])
  expect(after.entries[0]).toMatchObject({ revision: '2', sent: 0 })
  expect(after.nextDigest).not.toBe(report.digest)
})
