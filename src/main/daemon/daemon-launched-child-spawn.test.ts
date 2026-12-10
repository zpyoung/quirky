import { afterEach, describe, expect, it, vi } from 'vitest'
import { realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { spawnDaemonChildProcess } from './daemon-launched-child-spawn'

const { spawn, fork } = vi.hoisted(() => ({ spawn: vi.fn(), fork: vi.fn() }))
vi.mock('@quirky/process-host', () => ({ spawnProcess: spawn }))
vi.mock('@quirky/process-host/fork-process', () => ({ forkProcess: fork }))
vi.mock('../../shared/app-environment', () => ({
  getAppEnvironment: () => ({ getVersion: () => '1.0.0' })
}))
vi.mock('./daemon-launch-paths', () => ({ daemonLogArgs: () => [] }))

const options = {
  entryPath: '/app/daemon-entry.js',
  forkEntryPath: '/app/daemon-entry.js',
  userDataPath: '/tmp/quirky',
  socketPath: '/tmp/quirky/daemon.sock',
  tokenPath: '/tmp/quirky/token',
  pidPath: '/tmp/quirky/pid',
  launchNonce: 'scope-owner',
  macosLoginSessionWatch: false
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

describe('daemon launch scope ownership', () => {
  it('only arms lifetime cleanup through the private scope launcher', () => {
    spawnDaemonChildProcess(options, true)
    expect(fork).not.toHaveBeenCalled()
    expect(spawn).toHaveBeenCalledWith(
      expect.objectContaining({
        program: 'systemd-run',
        args: expect.arrayContaining([
          '--scope',
          '--unit=quirky-daemon-scope-owner.scope',
          '--property=TimeoutStopSec=5s',
          '--fresh-daemon-scope'
        ])
      })
    )
  })

  it('does not arm cleanup on the direct launch fallback', () => {
    spawnDaemonChildProcess(options, false)
    expect(spawn).not.toHaveBeenCalled()
    expect(fork).toHaveBeenCalledWith(
      expect.objectContaining({
        args: expect.not.arrayContaining(['--fresh-daemon-scope']),
        execArgv: [...process.execArgv, '--max-semi-space-size=4']
      })
    )
  })
})

describe('daemon launch environment', () => {
  const originalBus = process.env.DBUS_SESSION_BUS_ADDRESS
  afterEach(() => {
    if (originalBus === undefined) {
      delete process.env.DBUS_SESSION_BUS_ADDRESS
    } else {
      process.env.DBUS_SESSION_BUS_ADDRESS = originalBus
    }
  })

  it.each([false, true])(
    "never hands Chromium's disabled: bus marker to the daemon (scoped=%s)",
    (scoped) => {
      process.env.DBUS_SESSION_BUS_ADDRESS = 'disabled:'
      vi.stubEnv('BUN_BE_BUN', '1')
      vi.stubEnv('QUIRKY_TERMINAL_HOST_BIN', '/stale/quirky-terminal-host')
      spawnDaemonChildProcess(options, scoped)
      const spec = (scoped ? spawn : fork).mock.calls[0]?.[0]
      expect(spec.env).not.toHaveProperty('DBUS_SESSION_BUS_ADDRESS')
      expect(spec.env).not.toHaveProperty('BUN_BE_BUN')
      expect(spec.env).not.toHaveProperty('QUIRKY_TERMINAL_HOST_BIN')
      expect(spec.env.ELECTRON_RUN_AS_NODE).toBe('1')
    }
  )

  it('uses embedded Bun to run the detached child against its own terminal host', () => {
    vi.spyOn(process, 'versions', 'get').mockReturnValue({ ...process.versions, bun: '1.3.0' })
    vi.spyOn(process, 'argv', 'get').mockReturnValue([process.execPath, '/$bunfs/root/quirkyd.js'])
    vi.stubEnv('QUIRKY_TERMINAL_HOST_BIN', '/stale/quirky-terminal-host')
    spawnDaemonChildProcess(options, false)
    expect(fork).toHaveBeenCalledWith(
      expect.objectContaining({
        modulePath: options.forkEntryPath,
        execArgv: ['--no-env-file', '--config=/dev/null'],
        env: expect.objectContaining({
          BUN_BE_BUN: '1',
          QUIRKY_TERMINAL_HOST_BIN: join(
            dirname(realpathSync(process.execPath)),
            'bin',
            'quirky-terminal-host'
          )
        })
      })
    )
  })

  it('keeps a real session bus address', () => {
    process.env.DBUS_SESSION_BUS_ADDRESS = 'unix:path=/run/user/1000/bus'
    spawnDaemonChildProcess(options, false)
    expect(fork.mock.calls[0]?.[0].env.DBUS_SESSION_BUS_ADDRESS).toBe(
      'unix:path=/run/user/1000/bus'
    )
  })
})
