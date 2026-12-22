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

describe('LocalPtyProvider', () => {
  let provider: LocalPtyProvider
  let mockProc: LocalPtyMockProcess
  let exitCb: ((info: { exitCode: number; signal?: number }) => void) | undefined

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

  describe('write', () => {
    it('writes data to the PTY process', async () => {
      const { id } = await provider.spawn({ cols: 80, rows: 24 })
      expect(provider.write(id, 'hello')).toBe(true)
      expect(mockProc.write).toHaveBeenCalledWith('hello')
    })

    it('is a no-op for unknown PTY ids', () => {
      expect(provider.write('nonexistent', 'hello')).toBe(false)
      expect(mockProc.write).not.toHaveBeenCalled()
    })
  })

  describe('resize', () => {
    it('resizes the PTY process', async () => {
      const { id } = await provider.spawn({ cols: 80, rows: 24 })
      provider.resize(id, 120, 40)
      expect(mockProc.resize).toHaveBeenCalledWith(120, 40)
    })
  })

  describe('producer flow control', () => {
    it('pauses and resumes the node-pty process directly', async () => {
      const { id } = await provider.spawn({ cols: 80, rows: 24 })
      provider.pauseProducer(id)
      expect(mockProc.pause).toHaveBeenCalledTimes(1)
      provider.resumeProducer(id)
      expect(mockProc.resume).toHaveBeenCalledTimes(1)
    })

    it('is a no-op for unknown PTY ids', () => {
      expect(() => {
        provider.pauseProducer('nonexistent')
        provider.resumeProducer('nonexistent')
      }).not.toThrow()
      expect(mockProc.pause).not.toHaveBeenCalled()
      expect(mockProc.resume).not.toHaveBeenCalled()
    })

    it('swallows node-pty throws from a torn-down PTY', async () => {
      const { id } = await provider.spawn({ cols: 80, rows: 24 })
      mockProc.pause.mockImplementation(() => {
        throw new Error('read EIO')
      })
      mockProc.resume.mockImplementation(() => {
        throw new Error('read EIO')
      })
      expect(() => {
        provider.pauseProducer(id)
        provider.resumeProducer(id)
      }).not.toThrow()
    })
  })

  describe('event listeners', () => {
    it('notifies data listeners when PTY produces output', async () => {
      const dataHandler = vi.fn()
      provider.onData(dataHandler)
      const { id } = await provider.spawn({ cols: 80, rows: 24 })

      // Simulate node-pty data event
      const onDataCb = mockProc.onData.mock.calls[0][0]
      onDataCb('hello world')

      expect(dataHandler).toHaveBeenCalledWith({ id, data: 'hello world' })
    })

    it('classifies startup queries before runtime and public data listeners', async () => {
      const runtimeData = vi.fn()
      const dataHandler = vi.fn()
      provider.configure({ onData: runtimeData })
      provider.onData(dataHandler)
      const { id } = await provider.spawn({
        cols: 80,
        rows: 24,
        startupIngress: {
          colors: { foreground: '#2e3434', background: '#ffffff' },
          deadlineMs: 5_000
        }
      })
      const onDataCb = mockProc.onData.mock.calls[0][0]
      const query = '\x1b]10;?\x07'
      const echo = '^[]10;rgb:2e2e/3434/3434^[\\'

      onDataCb(query)
      onDataCb(echo)
      onDataCb('prompt')

      expect(mockProc.write).toHaveBeenCalledWith('\x1b]10;rgb:2e2e/3434/3434\x1b\\')
      expect(runtimeData.mock.calls.map((call) => call.slice(1))).toEqual([
        ['', expect.any(Number), query.length, true],
        ['', expect.any(Number), echo.length, true],
        ['prompt', expect.any(Number)]
      ])
      expect(dataHandler.mock.calls.map(([payload]) => payload)).toEqual([
        {
          id,
          data: '',
          sequenceChars: query.length,
          seq: query.length,
          transformed: true,
          runtimeFed: true
        },
        {
          id,
          data: '',
          sequenceChars: echo.length,
          seq: query.length + echo.length,
          transformed: true,
          runtimeFed: true
        },
        { id, data: 'prompt', runtimeFed: true }
      ])
    })

    it('notifies exit listeners when PTY exits', async () => {
      const exitHandler = vi.fn()
      provider.onExit(exitHandler)
      const { id, incarnationId } = await provider.spawn({ cols: 80, rows: 24 })

      // Simulate node-pty exit event
      exitCb?.({ exitCode: 0 })

      expect(exitHandler).toHaveBeenCalledWith({
        id,
        code: 0,
        incarnationId,
        cause: { kind: 'exited', exitCode: 0 }
      })
    })

    it('reports a signalled death as a signal, not as the zero node-pty pairs with it', async () => {
      const exitHandler = vi.fn()
      provider.onExit(exitHandler)
      const { id, incarnationId } = await provider.spawn({ cols: 80, rows: 24 })

      // node-pty reports an OOM/SIGKILL as {exitCode: 0, signal: 9}; dropping
      // the signal is what made a crash read as a clean finish (STA-4536).
      exitCb?.({ exitCode: 0, signal: 9 })

      expect(exitHandler).toHaveBeenCalledWith({
        id,
        code: 0,
        incarnationId,
        cause: { kind: 'signaled', signal: 9 }
      })
    })

    it('allows unsubscribing from events', async () => {
      const dataHandler = vi.fn()
      const unsub = provider.onData(dataHandler)
      const { id: _id } = await provider.spawn({ cols: 80, rows: 24 })

      unsub()
      const onDataCb = mockProc.onData.mock.calls[0][0]
      onDataCb('hello')

      expect(dataHandler).not.toHaveBeenCalled()
    })
  })
})
