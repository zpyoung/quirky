import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const {
  initDaemonPtyProviderMock,
  disconnectDaemonMock,
  shutdownDaemonMock,
  daemonOwnsFreshPersistentPtysMock,
  readDaemonPidRecordMock
} = vi.hoisted(() => ({
  initDaemonPtyProviderMock: vi.fn<(signal?: unknown, options?: unknown) => Promise<void>>(),
  disconnectDaemonMock: vi.fn<() => Promise<void>>(),
  shutdownDaemonMock: vi.fn<() => Promise<void>>(),
  daemonOwnsFreshPersistentPtysMock: vi.fn<() => boolean>(),
  readDaemonPidRecordMock: vi.fn<() => { pid: number } | null>()
}))

vi.mock('../daemon/daemon-provider-init', () => ({
  initDaemonPtyProvider: initDaemonPtyProviderMock
}))
vi.mock('../daemon/daemon-provider-state', () => ({
  disconnectDaemon: disconnectDaemonMock,
  // Exported here purely so the test can prove it is never reached — killing the daemon on
  // quirkyd shutdown is what would make an quirkyd restart destructive again.
  shutdownDaemon: shutdownDaemonMock,
  daemonOwnsFreshPersistentPtys: daemonOwnsFreshPersistentPtysMock,
  readDaemonPidRecord: readDaemonPidRecordMock
}))

const { startQuirkydDaemon, stopQuirkydDaemon } = await import('./quirkyd-daemon-supervision')
const { QuirkydTerminalsNotDurableError } = await import('./quirkyd-serve-supervision')
const { resolveQuirkydExitCode } = await import('./quirkyd-exit-code')
const { QUIRKY_SERVE_SUPERVISED_ENV, QUIRKYD_EXIT_TERMINALS_NOT_DURABLE } =
  await import('../../shared/serve-supervised-terminal-durability')

beforeEach(() => {
  initDaemonPtyProviderMock.mockResolvedValue()
  disconnectDaemonMock.mockResolvedValue()
  shutdownDaemonMock.mockResolvedValue()
  daemonOwnsFreshPersistentPtysMock.mockReturnValue(true)
  readDaemonPidRecordMock.mockReturnValue({ pid: 4242 })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

describe('startQuirkydDaemon', () => {
  it('reports live with the daemon pid once the provider is installed', async () => {
    await expect(startQuirkydDaemon()).resolves.toEqual({ state: 'live', pid: 4242 })
  })

  it('does not arm the macOS login-session death watch', async () => {
    await startQuirkydDaemon()
    // That watch retires the daemon when the spawning GUI login session dies. An quirkyd
    // daemon must survive its SSH session ending — arming it would kill every terminal the
    // moment the operator logged out, which is the opposite of the property being bought.
    expect(initDaemonPtyProviderMock).toHaveBeenCalledWith(undefined, {
      macosLoginSessionWatch: false,
      recycleStaleDaemonOnEveryPlatform: true,
      spawnAdmission: 'enforce'
    })
  })

  it('gives a cold Windows daemon a longer startup budget', async () => {
    await startQuirkydDaemon('win32')
    expect(initDaemonPtyProviderMock).toHaveBeenCalledWith(undefined, {
      macosLoginSessionWatch: false,
      recycleStaleDaemonOnEveryPlatform: true,
      spawnAdmission: 'enforce',
      startupTimeoutMs: 30_000
    })
  })

  it('retries the daemon spawn once before falling back to in-process terminals', async () => {
    initDaemonPtyProviderMock.mockRejectedValueOnce(new Error('Daemon startup timed out'))
    await expect(startQuirkydDaemon()).resolves.toEqual({ state: 'live', pid: 4242 })
    expect(initDaemonPtyProviderMock).toHaveBeenCalledTimes(2)
  })

  it('reports degraded when fresh terminals would fall back to the local provider', async () => {
    daemonOwnsFreshPersistentPtysMock.mockReturnValue(false)
    const result = await startQuirkydDaemon()
    expect(result.state).toBe('degraded')
  })

  it('fails open when the daemon cannot start at all', async () => {
    initDaemonPtyProviderMock.mockRejectedValue(new Error('node-pty is missing'))
    daemonOwnsFreshPersistentPtysMock.mockReturnValue(false)
    // Fail-open, like the desktop: git, worktrees and non-persistent terminals must still
    // serve. What must not happen is a thrown startup or a claim of persistence.
    await expect(startQuirkydDaemon()).resolves.toEqual({
      state: 'unavailable',
      reason: 'node-pty is missing'
    })
    expect(initDaemonPtyProviderMock).toHaveBeenCalledTimes(2)
  })

  it('refuses to serve a supervised host whose terminals would die with it', async () => {
    initDaemonPtyProviderMock.mockRejectedValue(new Error('daemon health check rejected'))
    process.env[QUIRKY_SERVE_SUPERVISED_ENV] = '1'
    const supervised = startQuirkydDaemon('linux')
    await expect(supervised).rejects.toBeInstanceOf(QuirkydTerminalsNotDurableError)
    const error = await supervised.catch((caught: unknown) => caught)
    expect(resolveQuirkydExitCode(error)).toBe(QUIRKYD_EXIT_TERMINALS_NOT_DURABLE)
    expect(String(error)).toContain('daemon health check rejected')
    expect(process.env[QUIRKY_SERVE_SUPERVISED_ENV]).toBeUndefined()

    await expect(startQuirkydDaemon('linux')).resolves.toMatchObject({ state: 'unavailable' })
  })
})

describe('stopQuirkydDaemon', () => {
  it('disconnects and never shuts the daemon down', async () => {
    await stopQuirkydDaemon()
    expect(disconnectDaemonMock).toHaveBeenCalledTimes(1)
    // The whole point of item 4: an quirkyd restart is non-destructive only if the daemon
    // outlives it. shutdownDaemon() kills the daemon and every PTY under it.
    expect(shutdownDaemonMock).not.toHaveBeenCalled()
  })
})
