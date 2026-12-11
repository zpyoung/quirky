import { readFile, rm, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { AiVaultSession } from '../../shared/ai-vault-types'
import { prepareSavedSessionHandoff } from './mobile-saved-session'

const { list, capture } = vi.hoisted(() => ({ list: vi.fn(), capture: vi.fn() }))
vi.mock('./cached-session-list', () => ({ listAiVaultSessions: list }))
vi.mock('./structured-chat-conversation-copy', () => ({ copyStructuredChatConversation: vi.fn() }))
vi.mock('./session-scanner-opencode-sqlite-worker-spawn', () => ({
  captureOpenCodeSqliteSessionViaWorker: capture,
  captureOpenCode2SqliteSessionViaWorker: capture,
  captureZcodeSqliteSessionViaWorker: capture,
  captureHermesSqliteSessionViaWorker: capture
}))

afterEach(() => vi.resetAllMocks())

const session: AiVaultSession = {
  id: 'local-row',
  executionHostId: 'local',
  agent: 'opencode',
  sessionId: 'session-1',
  title: 'Selected conversation',
  cwd: '/work',
  branch: null,
  model: null,
  filePath: '/recordings/opencode.db',
  codexHome: null,
  createdAt: null,
  updatedAt: null,
  modifiedAt: '2026-12-01T00:00:00.000Z',
  messageCount: 2,
  totalTokens: 0,
  previewMessages: [{ role: 'assistant', text: 'Recent answer', timestamp: null }],
  queuedMessageCount: 0,
  subagentTranscriptCount: 0,
  resumeCommand: 'opencode --session session-1',
  subagent: null
}

it.each([
  ['opencode', '/recordings/opencode.db', '/recordings/opencode.db'],
  ['opencode2', '/recordings/opencode-beta.db', '/recordings/opencode-beta.db'],
  ['zcode', '/recordings/db.sqlite', '/recordings/db.sqlite'],
  ['hermes', '/recordings/state.db#session-1', '/recordings/state.db']
] as const)('exports only the selected %s History transcript', async (agent, filePath, dbPath) => {
  const row = { ...session, agent, filePath }
  list.mockResolvedValue({ sessions: [row] })
  capture.mockResolvedValue({
    session: row,
    messages: [
      { role: 'user', text: 'Earlier prompt outside the preview', timestamp: null },
      ...row.previewMessages
    ]
  })

  const result = await prepareSavedSessionHandoff({
    id: row.id,
    agent,
    filePath,
    sessionId: row.sessionId
  })
  const exported = result.full?.split('\n').find((line) => line.endsWith('/transcript.txt'))
  if (!exported) {
    throw new Error('No transcript export in the full handoff')
  }
  try {
    expect(capture).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ dbPath, sessionId: row.sessionId })
    )
    expect(result.full).not.toContain(dbPath)
    expect(result.focused).not.toContain(dbPath)
    expect((await stat(exported)).mode & 0o777).toBe(0o400)
    expect(await readFile(exported, 'utf8')).toBe(
      'user:\nEarlier prompt outside the preview\n\nassistant:\nRecent answer\n\n'
    )
  } finally {
    await rm(dirname(exported), { recursive: true, force: true })
  }
})

it('retains the focused preview when the selected transcript exceeds the export budget', async () => {
  list.mockResolvedValue({ sessions: [session] })
  capture.mockResolvedValue({
    session,
    messages: [{ role: 'assistant', text: 'a'.repeat(8 * 1024 * 1024), timestamp: null }]
  })
  const { id, agent, sessionId, filePath } = session
  const result = await prepareSavedSessionHandoff({ id, agent, sessionId, filePath })
  expect(result.full).toBeUndefined()
  expect(result.focused).toContain('Recent answer')
  expect(result.focused).not.toContain(filePath)
})
