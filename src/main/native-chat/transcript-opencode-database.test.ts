import { afterEach, describe, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { homedir } from 'node:os'
import type { OpenCodeTranscriptSignal } from './transcript-opencode-sqlite-query'

const mocks = vi.hoisted(() => ({
  native: vi.fn(async (): Promise<string[]> => []),
  access: vi.fn(async () => {}),
  readSignal: vi.fn(
    async (
      _args: { dbPath: string; sessionId: string },
      _signal?: AbortSignal
    ): Promise<OpenCodeTranscriptSignal | null> => null
  )
}))
vi.mock('node:fs/promises', () => ({ access: mocks.access }))
vi.mock('../opencode-usage/opencode-database-discovery', () => ({
  listOpenCodeDatabases: mocks.native,
  compareOpenCodeClaimPriority: (a: string, b: string) => a.localeCompare(b)
}))
vi.mock('../ai-vault/session-scanner-opencode-sqlite-worker-spawn', () => ({
  readOpenCodeTranscriptSignalViaWorker: mocks.readSignal,
  readOpenCodeTranscriptPageViaWorker: vi.fn()
}))
import {
  resolveOpenCodeTranscriptDbPath,
  openCodeTranscriptDefaultDeps
} from './transcript-opencode'

afterEach(() => {
  vi.resetAllMocks()
  vi.useRealTimers()
})

describe('OpenCode transcript owning-host database discovery', () => {
  it('reports a missing ZCode install as unavailable without a SQLite refusal', async () => {
    mocks.access.mockRejectedValue(Object.assign(new Error('missing'), { code: 'ENOENT' }))
    await expect(
      openCodeTranscriptDefaultDeps.resolveDbPath('z-session', undefined, 'zcode')
    ).resolves.toBeNull()
    expect(mocks.readSignal).not.toHaveBeenCalled()
  })
  it('opens a ZCode session from its own store without listing OpenCode databases', async () => {
    mocks.readSignal.mockResolvedValue({
      messageCount: 1,
      partCount: 1,
      maxMessageRowId: 1,
      maxPartTimeUpdated: 1
    })
    await expect(
      openCodeTranscriptDefaultDeps.resolveDbPath('z-session', undefined, 'zcode')
    ).resolves.toBe(join(homedir(), '.zcode', 'cli', 'db', 'db.sqlite'))
    expect(mocks.native).not.toHaveBeenCalled()
  })

  it('caps candidate probes when a session is missing', async () => {
    mocks.native.mockResolvedValue(Array.from({ length: 40 }, (_, index) => `db-${index}`))
    await expect(resolveOpenCodeTranscriptDbPath('missing')).resolves.toBe(null)
    expect(mocks.readSignal).toHaveBeenCalledTimes(32)
  })

  it.each(['database is locked', 'file is not a database'])(
    'continues to the next candidate after %s',
    async (message) => {
      mocks.native.mockResolvedValue(['a.db', 'b.db'])
      mocks.readSignal.mockRejectedValueOnce(new Error(message)).mockResolvedValueOnce({
        messageCount: 1,
        partCount: 1,
        maxMessageRowId: 1,
        maxPartTimeUpdated: 1
      })
      await expect(resolveOpenCodeTranscriptDbPath('session')).resolves.toBe('b.db')
      expect(mocks.readSignal).toHaveBeenCalledTimes(2)
    }
  )

  it('retains the first probe failure when no candidate has the session', async () => {
    const refusal = new Error('database is locked')
    mocks.native.mockResolvedValue(['a.db', 'b.db'])
    mocks.readSignal.mockRejectedValueOnce(refusal).mockResolvedValueOnce(null)
    await expect(resolveOpenCodeTranscriptDbPath('session')).rejects.toBe(refusal)
    expect(mocks.readSignal).toHaveBeenCalledTimes(2)
  })

  it('caps failed probes as well as missing-session probes', async () => {
    const error = new Error('file is not a database')
    mocks.native.mockResolvedValue(Array.from({ length: 40 }, (_, index) => `db-${index}`))
    mocks.readSignal.mockRejectedValue(error)
    await expect(resolveOpenCodeTranscriptDbPath('session')).rejects.toBe(error)
    expect(mocks.readSignal).toHaveBeenCalledTimes(32)
  })

  it('rethrows cancellation during a probe without trying the next candidate', async () => {
    const controller = new AbortController()
    const reason = new Error('caller cancelled the probe')
    mocks.native.mockResolvedValue(['a.db', 'b.db'])
    mocks.readSignal.mockImplementationOnce(async () => {
      controller.abort(reason)
      throw new Error('database is locked')
    })
    await expect(
      openCodeTranscriptDefaultDeps.resolveDbPath('session', controller.signal)
    ).rejects.toBe(reason)
    expect(mocks.readSignal).toHaveBeenCalledOnce()
  })

  it('aborts a slow candidate within the discovery deadline, including its in-flight read', async () => {
    vi.useFakeTimers()
    mocks.native.mockResolvedValue(['slow.db'])
    mocks.readSignal.mockImplementation(() => new Promise(() => {}))
    const pending = resolveOpenCodeTranscriptDbPath('session')
    const assertion = expect(pending).rejects.toThrow('database discovery exceeded its time limit')
    await vi.advanceTimersByTimeAsync(5000)
    await assertion
    const readSignal = mocks.readSignal.mock.calls[0]?.[1]
    expect(readSignal?.aborted).toBe(true)
  })

  it('propagates caller cancellation rather than reporting a missing local transcript', async () => {
    const controller = new AbortController()
    controller.abort(new Error('cancelled'))
    await expect(
      openCodeTranscriptDefaultDeps.resolveDbPath('session', controller.signal)
    ).rejects.toThrow('cancelled')
    expect(mocks.readSignal).not.toHaveBeenCalled()
  })
})
