import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import SyncDatabase from '../sqlite/sync-database'
import { handleOpenCodeSqliteRequest } from './session-scanner-opencode-sqlite-dispatch'
import type { OpenCodeSqliteParseRequest } from './session-scanner-opencode-sqlite-worker-protocol'
import { readAiVaultFirstUserPrompt } from './session-first-user-prompt-read'

const reader = vi.hoisted(() => ({ v1: vi.fn(), v2: vi.fn(), hermes: vi.fn() }))
vi.mock('./session-scanner-opencode-sqlite-worker-spawn', () => ({
  parseOpenCodeSqliteSessionViaWorker: reader.v1,
  parseOpenCode2SqliteSessionViaWorker: reader.v2,
  parseHermesSqliteSessionViaWorker: reader.hermes
}))

beforeEach(() => {
  reader.v1.mockReset().mockResolvedValue({ firstUserPrompt: 'full first prompt' })
  reader.v2.mockReset().mockResolvedValue({ firstUserPrompt: 'full second-schema prompt' })
  reader.hermes.mockReset()
})

it('asks the host reader for the full prompt instead of opening SQLite in the calling process', async () => {
  expect(
    await readAiVaultFirstUserPrompt({
      agent: 'opencode',
      filePath: '/home/me/opencode.db#session-1'
    })
  ).toEqual({ prompt: 'full first prompt' })
  expect(reader.v1).toHaveBeenCalledWith({
    dbPath: '/home/me/opencode.db',
    sessionId: 'session-1',
    platform: process.platform,
    fullFirstUserPrompt: true
  })
})

it('supports the v2 schema through the same full-prompt worker contract', async () => {
  expect(
    await readAiVaultFirstUserPrompt({
      agent: 'opencode2',
      filePath: '/home/me/opencode.db',
      sessionId: 'channel/session-1'
    })
  ).toEqual({ prompt: 'full second-schema prompt' })
  expect(reader.v2).toHaveBeenCalledWith(
    expect.objectContaining({
      sessionId: 'channel/session-1',
      fullFirstUserPrompt: true
    })
  )
  expect(reader.v1).not.toHaveBeenCalled()
})

it('does not substitute local history for a remote session', async () => {
  expect(
    await readAiVaultFirstUserPrompt({
      agent: 'opencode',
      filePath: '/home/me/opencode.db',
      sessionId: 'session-1',
      executionHostId: 'ssh:host'
    })
  ).toEqual({ prompt: null })
  expect(reader.v1).not.toHaveBeenCalled()
})

it('degrades a failed guest read to an unavailable prompt', async () => {
  reader.v1.mockRejectedValue(new Error('guest stopped'))
  expect(
    await readAiVaultFirstUserPrompt({
      agent: 'opencode',
      filePath: '/home/me/opencode.db',
      sessionId: 'session-1'
    })
  ).toEqual({ prompt: null })
})

it('reads the whole first typed prompt of a Hermes chat longer than its preview', async () => {
  // Replaces the worker transport only: the real dispatch reads a real store.
  reader.hermes.mockImplementation(
    async (args: Omit<OpenCodeSqliteParseRequest, 'id' | 'kind'>) => {
      const response = await handleOpenCodeSqliteRequest({
        ...args,
        id: 1,
        kind: 'parse',
        agent: 'hermes'
      })
      return response.ok ? response.value : Promise.reject(new Error(response.error))
    }
  )
  const home = await mkdtemp(join(tmpdir(), 'quirky-first-prompt-hermes-'))
  try {
    const dbPath = join(home, 'state.db')
    const firstPrompt = `Port the billing export.\n\n${'Keep every column. '.repeat(20)}\n- Then add tests.`
    const db = new SyncDatabase(dbPath)
    try {
      db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, parent_session_id TEXT, started_at REAL, title TEXT);
        CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, timestamp REAL);
        INSERT INTO sessions VALUES ('s1', NULL, 1760000000, 'Billing export');`)
      const insert = db.prepare('INSERT INTO messages VALUES (?, ?, ?, ?, ?)')
      const turns = [
        '<task-notification>build finished</task-notification>',
        firstPrompt,
        ...Array.from({ length: 14 }, (_, index) => `later turn ${index}`)
      ]
      turns.forEach((content, index) =>
        insert.run(
          index + 1,
          's1',
          index > 1 && index % 2 === 0 ? 'assistant' : 'user',
          content,
          1760000001 + index
        )
      )
    } finally {
      db.close()
    }

    expect(await readAiVaultFirstUserPrompt({ agent: 'hermes', filePath: `${dbPath}#s1` })).toEqual(
      { prompt: firstPrompt }
    )
    // The worker does not inherit the caller's capture mode, so the request must carry it.
    expect(reader.hermes).toHaveBeenCalledWith(
      expect.objectContaining({ dbPath, sessionId: 's1', fullFirstUserPrompt: true })
    )
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
