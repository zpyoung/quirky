import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const nodePty = vi.hoisted(() => ({ spawn: vi.fn() }))
vi.mock('node-pty', () => nodePty)

import { runPtySpawnHealthProbe } from './spawn-preflight'

function exitingPty(exitCode: number) {
  let listener: ((event: { exitCode: number }) => void) | undefined
  const proc = {
    kill: vi.fn(),
    onExit: vi.fn((callback: typeof listener) => {
      listener = callback
      queueMicrotask(() => listener?.({ exitCode }))
      return { dispose: () => (listener = undefined) }
    })
  }
  nodePty.spawn.mockReturnValue(proc)
  return proc
}

describe('PTY spawn health probe teardown', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  const arch = Object.getOwnPropertyDescriptor(process, 'arch')!
  const bunVersion = Object.getOwnPropertyDescriptor(process.versions, 'bun')
  const previousUserDataPath = process.env.QUIRKY_USER_DATA_PATH
  let userDataPath: string

  beforeEach(() => {
    nodePty.spawn.mockReset()
    userDataPath = mkdtempSync(join(tmpdir(), 'quirky-pty-health-probe-'))
    process.env.QUIRKY_USER_DATA_PATH = userDataPath
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', platform)
    Object.defineProperty(process, 'arch', arch)
    if (bunVersion) {
      Object.defineProperty(process.versions, 'bun', bunVersion)
    } else {
      Reflect.deleteProperty(process.versions, 'bun')
    }
    vi.unstubAllEnvs()
    if (previousUserDataPath === undefined) {
      delete process.env.QUIRKY_USER_DATA_PATH
    } else {
      process.env.QUIRKY_USER_DATA_PATH = previousUserDataPath
    }
    rmSync(userDataPath, { recursive: true, force: true })
  })

  it('kills a cleanly exited Windows probe so its conout worker cannot hold the process open', async () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    const proc = exitingPty(0)

    await expect(runPtySpawnHealthProbe()).resolves.toBeUndefined()

    expect(nodePty.spawn.mock.calls[0]![2]).toMatchObject({ useConptyDll: true })
    expect(proc.kill).toHaveBeenCalledOnce()
  })

  it('kills a Windows probe that exits non-zero', async () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    const proc = exitingPty(1)

    await expect(runPtySpawnHealthProbe()).rejects.toThrow(/exited with code 1/)
    expect(proc.kill).toHaveBeenCalledOnce()
  })

  it('leaves a cleanly exited POSIX probe alone', async () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })
    vi.stubEnv('BUN_BE_BUN', '1')
    vi.stubEnv('QUIRKY_TERMINAL_HOST_BIN', '/stale/quirky-terminal-host')
    const proc = exitingPty(0)

    await expect(runPtySpawnHealthProbe()).resolves.toBeUndefined()

    expect(nodePty.spawn.mock.calls[0]![2]).not.toHaveProperty('useConptyDll')
    expect(nodePty.spawn.mock.calls[0]![2].env).not.toHaveProperty('BUN_BE_BUN')
    expect(nodePty.spawn.mock.calls[0]![2].env).not.toHaveProperty('QUIRKY_TERMINAL_HOST_BIN')
    expect(proc.kill).not.toHaveBeenCalled()
  })

  it('does not fall back to node-pty in a Bun script child if the slot host is missing', async () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'darwin' })
    Object.defineProperty(process, 'arch', { configurable: true, value: 'arm64' })
    Object.defineProperty(process.versions, 'bun', { configurable: true, value: '1.3.0' })
    const host = join(userDataPath, 'bin', 'quirky-terminal-host')
    vi.stubEnv('BUN_BE_BUN', '1')
    vi.stubEnv('QUIRKY_TERMINAL_HOST_BIN', host)
    exitingPty(0)
    // Isolate one-time daemon startup state from the other probes.
    vi.resetModules()
    const { consumeDaemonTerminalHostEnvironment } = await import('./standalone-terminal-host-path')
    const { runPtySpawnHealthProbe: runDetachedProbe } = await import('./spawn-preflight')
    consumeDaemonTerminalHostEnvironment()
    expect(process.env.BUN_BE_BUN).toBeUndefined()
    expect(process.env.QUIRKY_TERMINAL_HOST_BIN).toBeUndefined()

    await expect(runDetachedProbe()).rejects.toThrow(
      `Standalone quirkyd requires an executable terminal host at ${host}`
    )
  })
})
