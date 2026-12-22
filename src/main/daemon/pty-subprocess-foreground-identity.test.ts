// Foreground process reporting: node-pty names, agent enrichment and its cache.
import { describe, expect, it, vi } from 'vitest'
import type * as LocalPtyUtils from '../providers/local-pty-utils'

const {
  spawnMock,
  validateWorkingDirectoryMock,
  resolveUnixShellPathMock,
  resolveAgentForegroundProcessMock
} = vi.hoisted(() => ({
  spawnMock: vi.fn(),
  resolveUnixShellPathMock: vi.fn((shellPath: string) => shellPath),
  resolveAgentForegroundProcessMock: vi.fn(),
  validateWorkingDirectoryMock: vi.fn((cwd: string) => {
    if (cwd.includes('definitely-missing')) {
      throw new Error(
        `Working directory "${cwd}" does not exist. It may have been deleted or is on an unmounted volume.`
      )
    }
  })
}))

vi.mock('node-pty', () => ({
  spawn: spawnMock
}))

vi.mock('../providers/local-pty-utils', async (importOriginal) => {
  const actual = await importOriginal<typeof LocalPtyUtils>()
  return {
    ...actual,
    getNodePtySpawnHelperCandidates: () => [import.meta.filename],
    resolveUnixShellPath: resolveUnixShellPathMock,
    validateWorkingDirectory: validateWorkingDirectoryMock,
    validateWorkingDirectoryAsync: validateWorkingDirectoryMock
  }
})

vi.mock('../providers/agent-foreground-process', () => ({
  resolveAgentForegroundProcessWithAvailability: async (...args: unknown[]) => {
    const value = await resolveAgentForegroundProcessMock(...args)
    return value && typeof value === 'object' && 'available' in value
      ? value
      : { available: true, processName: value }
  }
}))

import { createPtySubprocess } from './pty-subprocess'
import { mockPtyProcess, useDaemonPtySubprocessEnv } from './pty-subprocess-test-harness'

describe('createPtySubprocess', () => {
  useDaemonPtySubprocessEnv({
    spawnMock,
    resolveUnixShellPathMock,
    resolveAgentForegroundProcessMock,
    validateWorkingDirectoryMock
  })

  it('normalizes foreground process names from node-pty', async () => {
    const proc = mockPtyProcess()
    proc.process = '/opt/homebrew/bin/codex'
    spawnMock.mockReturnValue(proc)

    const handle = await createPtySubprocess({
      sessionId: 'test',
      cols: 80,
      rows: 24
    })

    expect(handle.getForegroundProcess()).toBe('codex')
  })

  it('reads only fresh cached names for inventory without inspecting the process', async () => {
    const proc = mockPtyProcess()
    proc.process = 'codex'
    spawnMock.mockReturnValue(proc)
    const handle = await createPtySubprocess({ sessionId: 'test', cols: 80, rows: 24 })
    expect(handle.getForegroundProcess({ cachedOnly: true })).toBeNull()
    expect(resolveAgentForegroundProcessMock).not.toHaveBeenCalled()
    expect(handle.getForegroundProcess()).toBe('codex')
    const readProcess = vi.fn(() => {
      throw new Error('inventory must not inspect')
    })
    Object.defineProperty(proc, 'process', { get: readProcess })
    expect(handle.getForegroundProcess({ cachedOnly: true })).toBe('codex')
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10_000)
    try {
      expect(handle.getForegroundProcess({ cachedOnly: true })).toBeNull()
      expect(readProcess).not.toHaveBeenCalled()
      expect(resolveAgentForegroundProcessMock).not.toHaveBeenCalled()
    } finally {
      clock.mockRestore()
    }
  })

  it('serves daemon wrapper agent foreground from an async cache without blocking', async () => {
    const proc = mockPtyProcess()
    proc.process = 'node'
    spawnMock.mockReturnValue(proc)
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    let resolveForeground!: (processName: string) => void
    resolveAgentForegroundProcessMock.mockReturnValue(
      new Promise<string>((resolve) => {
        resolveForeground = resolve
      })
    )

    try {
      const handle = await createPtySubprocess({
        sessionId: 'test',
        cols: 80,
        rows: 24
      })

      expect(handle.getForegroundProcess()).toBe('node')
      expect(resolveAgentForegroundProcessMock).toHaveBeenCalledWith(
        proc.pid,
        'node',
        expect.any(Object)
      )

      resolveForeground('codex')
      await vi.waitFor(() => expect(handle.getForegroundProcess()).toBe('codex'))
    } finally {
      if (platform) {
        Object.defineProperty(process, 'platform', platform)
      }
    }
  })

  it('serves the resolved agent identity past the cache TTL while a wrapper holds the foreground', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-16T12:00:00.000Z'))
    const proc = mockPtyProcess()
    proc.process = 'node'
    spawnMock.mockReturnValue(proc)
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    resolveAgentForegroundProcessMock.mockResolvedValue('grok')

    try {
      const handle = await createPtySubprocess({
        sessionId: 'test',
        cols: 80,
        rows: 24
      })

      expect(handle.getForegroundProcess()).toBe('node')
      await Promise.resolve()
      await Promise.resolve()
      expect(handle.getForegroundProcess()).toBe('grok')

      // Why: renderer reads poll slower than the 1s cache TTL — an expired
      // cache must keep answering with the resolved identity, not the wrapper.
      vi.advanceTimersByTime(1_500)
      expect(handle.getForegroundProcess()).toBe('grok')
    } finally {
      vi.useRealTimers()
      if (platform) {
        Object.defineProperty(process, 'platform', platform)
      }
    }
  })

  it('clears an expired identity when the wrapper tree no longer resolves to an agent', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-16T12:00:00.000Z'))
    const proc = mockPtyProcess()
    proc.process = 'node'
    spawnMock.mockReturnValue(proc)
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    resolveAgentForegroundProcessMock.mockResolvedValueOnce('grok').mockResolvedValue('node')

    try {
      const handle = await createPtySubprocess({
        sessionId: 'test',
        cols: 80,
        rows: 24
      })

      expect(handle.getForegroundProcess()).toBe('node')
      await Promise.resolve()
      await Promise.resolve()
      expect(handle.getForegroundProcess()).toBe('grok')
      // Flush the first refresh's finally so the next read can revalidate.
      await Promise.resolve()
      await Promise.resolve()

      // An unrelated wrapper (e.g. npm) now owns the pane: the stale-served
      // identity is revalidated and dropped once the refresh finds no agent.
      vi.advanceTimersByTime(1_500)
      expect(handle.getForegroundProcess()).toBe('grok')
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
      expect(handle.getForegroundProcess()).toBe('node')
    } finally {
      vi.useRealTimers()
      if (platform) {
        Object.defineProperty(process, 'platform', platform)
      }
    }
  })

  it('serves daemon shell-rooted agent foreground from an async cache', async () => {
    const proc = mockPtyProcess()
    proc.process = 'zsh'
    spawnMock.mockReturnValue(proc)
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    let resolveForeground!: (processName: string) => void
    resolveAgentForegroundProcessMock.mockReturnValue(
      new Promise<string>((resolve) => {
        resolveForeground = resolve
      })
    )

    try {
      const handle = await createPtySubprocess({
        sessionId: 'test',
        cols: 80,
        rows: 24
      })

      expect(handle.getForegroundProcess()).toBe('zsh')
      expect(resolveAgentForegroundProcessMock).toHaveBeenCalledWith(
        proc.pid,
        'zsh',
        expect.any(Object)
      )

      resolveForeground('codex')
      await vi.waitFor(() => expect(handle.getForegroundProcess()).toBe('codex'))
    } finally {
      if (platform) {
        Object.defineProperty(process, 'platform', platform)
      }
    }
  })

  it('serves Unix agent foreground when node-pty reports an agent child process', async () => {
    const proc = mockPtyProcess()
    proc.process = 'uv'
    spawnMock.mockReturnValue(proc)
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    let resolveForeground!: (processName: string) => void
    resolveAgentForegroundProcessMock.mockReturnValue(
      new Promise<string>((resolve) => {
        resolveForeground = resolve
      })
    )

    try {
      const handle = await createPtySubprocess({
        sessionId: 'test',
        cols: 80,
        rows: 24
      })

      expect(handle.getForegroundProcess()).toBe('uv')
      expect(resolveAgentForegroundProcessMock).toHaveBeenCalledWith(
        proc.pid,
        'uv',
        expect.any(Object)
      )

      resolveForeground('claude')
      await vi.waitFor(() => expect(handle.getForegroundProcess()).toBe('claude'))
    } finally {
      if (platform) {
        Object.defineProperty(process, 'platform', platform)
      }
    }
  })

  it('does not let stale shell enrichment clear a newer direct agent foreground cache', async () => {
    const proc = mockPtyProcess()
    proc.process = 'zsh'
    spawnMock.mockReturnValue(proc)
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    let resolveForeground!: (processName: string) => void
    resolveAgentForegroundProcessMock.mockReturnValue(
      new Promise<string>((resolve) => {
        resolveForeground = resolve
      })
    )

    try {
      const handle = await createPtySubprocess({
        sessionId: 'test',
        cols: 80,
        rows: 24
      })

      expect(handle.getForegroundProcess()).toBe('zsh')
      proc.process = 'codex'
      expect(handle.getForegroundProcess()).toBe('codex')

      resolveForeground('zsh')
      await Promise.resolve()
      await Promise.resolve()

      proc.process = 'zsh'
      expect(handle.getForegroundProcess()).toBe('codex')
    } finally {
      if (platform) {
        Object.defineProperty(process, 'platform', platform)
      }
    }
  })

  it('keeps menu startup agent foreground through early negative shell enrichment', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-16T12:00:00.000Z'))
    const proc = mockPtyProcess()
    proc.process = 'zsh'
    spawnMock.mockReturnValue(proc)
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    resolveAgentForegroundProcessMock.mockResolvedValue('zsh')

    try {
      const handle = await createPtySubprocess({
        sessionId: 'test',
        cols: 80,
        rows: 24,
        cwd: '/repo/quirky',
        command: 'codex'
      })

      expect(handle.getForegroundProcess()).toBe('codex')
      expect(resolveAgentForegroundProcessMock).toHaveBeenCalledWith(
        proc.pid,
        'zsh',
        expect.any(Object)
      )

      await Promise.resolve()
      expect(handle.getForegroundProcess()).toBe('codex')

      vi.advanceTimersByTime(4_999)
      expect(handle.getForegroundProcess()).toBe('codex')

      vi.advanceTimersByTime(2)
      expect(handle.getForegroundProcess()).toBe('zsh')
    } finally {
      vi.useRealTimers()
      if (platform) {
        Object.defineProperty(process, 'platform', platform)
      }
    }
  })

  it('treats node-pty terminal name as inconclusive foreground process', async () => {
    const proc = mockPtyProcess()
    proc.process = 'xterm-256color'
    spawnMock.mockReturnValue(proc)
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { value: 'linux' })

    try {
      const handle = await createPtySubprocess({
        sessionId: 'test',
        cols: 80,
        rows: 24
      })

      expect(handle.getForegroundProcess()).toBeNull()
    } finally {
      if (platform) {
        Object.defineProperty(process, 'platform', platform)
      }
    }
  })
})
