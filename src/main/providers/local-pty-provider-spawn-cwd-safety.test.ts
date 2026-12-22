import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as MacosTccLoginShell from './macos-tcc-login-shell'

const {
  existsSyncMock,
  statSyncMock,
  accessSyncMock,
  mkdirSyncMock,
  writeFileSyncMock,
  spawnMock,
  prepareMacosTccLoginShellMock,
  resolveAgentForegroundProcessMock,
  killWithDescendantSweepMock,
  createShellPromptReadinessProbeMock
} = vi.hoisted(() => ({
  existsSyncMock: vi.fn(),
  statSyncMock: vi.fn(),
  accessSyncMock: vi.fn(),
  mkdirSyncMock: vi.fn(),
  writeFileSyncMock: vi.fn(),
  spawnMock: vi.fn(),
  prepareMacosTccLoginShellMock: vi.fn(),
  resolveAgentForegroundProcessMock: vi.fn(),
  killWithDescendantSweepMock: vi.fn(),
  createShellPromptReadinessProbeMock: vi.fn()
}))

vi.mock('fs', () => ({
  existsSync: existsSyncMock,
  statSync: statSyncMock,
  accessSync: accessSyncMock,
  mkdirSync: mkdirSyncMock,
  writeFileSync: writeFileSyncMock,
  chmodSync: vi.fn(),
  renameSync: vi.fn(),
  rmSync: vi.fn(),
  constants: { X_OK: 1 }
}))

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn(() => '/tmp/quirky-user-data')
  }
}))

vi.mock('node-pty', () => ({
  spawn: spawnMock
}))

vi.mock('./macos-tcc-login-shell', async (importOriginal) => ({
  ...(await importOriginal<typeof MacosTccLoginShell>()),
  prepareMacosTccLoginShell: prepareMacosTccLoginShellMock
}))

vi.mock('../pty-descendant-termination', () => ({
  killWithDescendantSweep: killWithDescendantSweepMock
}))

vi.mock('./agent-foreground-process', () => ({
  resolveAgentForegroundProcessWithAvailability: (...args: unknown[]) =>
    resolveAgentForegroundProcessMock(...args)
}))

vi.mock('../shell-prompt-readiness-probe', () => ({
  createShellPromptReadinessProbe: createShellPromptReadinessProbeMock
}))

import { LocalPtyProvider } from './local-pty-provider'
import {
  applyLocalPtyProviderMockDefaults,
  createLocalPtyMockProcess,
  installLocalPtyProviderEnvSandbox,
  type LocalPtyMockProcess
} from './local-pty-provider-test-harness'
import { isRootLikePath } from './pty-path-safety'

describe('LocalPtyProvider', () => {
  let provider: LocalPtyProvider
  let mockProc: LocalPtyMockProcess
  let exitCb: ((info: { exitCode: number }) => void) | undefined

  installLocalPtyProviderEnvSandbox()

  beforeEach(() => {
    applyLocalPtyProviderMockDefaults({
      existsSyncMock,
      statSyncMock,
      accessSyncMock,
      mkdirSyncMock,
      writeFileSyncMock,
      prepareMacosTccLoginShellMock,
      resolveAgentForegroundProcessMock,
      killWithDescendantSweepMock,
      createShellPromptReadinessProbeMock
    })

    exitCb = undefined
    mockProc = createLocalPtyMockProcess({
      get: () => exitCb,
      set: (cb) => {
        exitCb = cb
      }
    })
    spawnMock.mockReturnValue(mockProc)

    provider = new LocalPtyProvider()
  })

  describe('spawn', () => {
    it('calls node-pty spawn with correct args', async () => {
      await provider.spawn({ cols: 120, rows: 40, cwd: '/tmp' })
      expect(spawnMock).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(Array),
        expect.objectContaining({
          cols: 120,
          rows: 40,
          cwd: '/tmp'
        })
      )
    })

    it('throws when cwd does not exist', async () => {
      existsSyncMock.mockImplementation((p: string) => p !== '/nonexistent')
      await expect(provider.spawn({ cols: 80, rows: 24, cwd: '/nonexistent' })).rejects.toThrow(
        'does not exist'
      )
    })

    it('allows an explicitly requested plain shell at POSIX root', async () => {
      await provider.spawn({ cols: 80, rows: 24, cwd: '/' })

      expect(spawnMock).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(Array),
        expect.objectContaining({ cwd: '/' })
      )
    })

    it('falls back to the safe default cwd for automatic agent startup without an explicit cwd', async () => {
      spawnMock.mockClear()
      const origHome = process.env.HOME
      // Pin HOME so we assert the exact resolved candidate, not just non-root-ness —
      // catches regressions where resolveSafePtyDefaultCwd picks an unintended home.
      process.env.HOME = '/home/testuser'

      try {
        // Why: an omitted cwd resolves to a guaranteed-safe default home (the
        // guard only rejects root-like paths), so the agent must still launch.
        await expect(
          provider.spawn({ cols: 80, rows: 24, command: 'codex' })
        ).resolves.toBeDefined()

        const spawnCall = spawnMock.mock.calls.at(-1)!
        expect(spawnCall[2].cwd).toBe('/home/testuser')
        expect(isRootLikePath(spawnCall[2].cwd)).toBe(false)
      } finally {
        if (origHome === undefined) {
          delete process.env.HOME
        } else {
          process.env.HOME = origHome
        }
      }
    })

    it('rejects automatic agent startup at POSIX root', async () => {
      spawnMock.mockClear()

      await expect(
        provider.spawn({ cols: 80, rows: 24, cwd: '/', command: 'claude' })
      ).rejects.toThrow(/requires a non-root workspace/)

      expect(spawnMock).not.toHaveBeenCalled()
    })
  })
})
