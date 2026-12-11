import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./quirkyd-browser-startup', () => ({
  startQuirkydBrowserProvider: () => ({ ready: Promise.resolve(), stop: async () => {} })
}))

import { QUIRKYD_LOCK_FILE_NAME, readQuirkydInstanceLockRecord } from './quirkyd-instance-lock'
import { startQuirkydWithHost } from './quirkyd-lifecycle'
import { isDesktopBrowserBridgeHostEnabled } from '../runtime/desktop-browser-bridge/desktop-browser-bridge-registry'
import { QUIRKYD_MANAGED_ACTIVATION_ROOT_ENV } from '../../shared/quirkyd-managed-launch-env'
import { SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE } from '../../shared/single-instance-exit-code'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function dataRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'quirkyd-lifecycle-host-'))
  roots.push(root)
  return root
}

describe('startQuirkydWithHost', () => {
  it('names the instance a managed stop must address, and releases its lock on a clean stop', async () => {
    const root = dataRoot()
    const handle = await startQuirkydWithHost(
      root,
      async () => ({}),
      () => {}
    )
    expect(readQuirkydInstanceLockRecord(handle.instance.lockPath)).toMatchObject({
      pid: handle.instance.pid,
      nonce: handle.instance.nonce
    })
    await handle.stop()
    expect(existsSync(join(root, QUIRKYD_LOCK_FILE_NAME))).toBe(false)
  })

  it('keeps the instance lock when a runtime writer could not be stopped', async () => {
    const root = dataRoot()
    const failure = new Error('profile writer still running')
    const handle = await startQuirkydWithHost(
      root,
      async (registerCleanup) => {
        registerCleanup(() => {
          throw failure
        })
        return {}
      },
      () => {}
    )
    await expect(handle.stop()).rejects.toBe(failure)
    expect(existsSync(join(root, QUIRKYD_LOCK_FILE_NAME))).toBe(true)
  })

  it('keeps the instance lock when a quit handler fails', async () => {
    const root = dataRoot()
    const handle = await startQuirkydWithHost(
      root,
      async () => ({}),
      () => {
        throw new AggregateError([new Error('handler')], 'quirkyd_quit_handlers_failed')
      }
    )
    await expect(handle.stop()).rejects.toThrow('quirkyd_quit_handlers_failed')
    expect(existsSync(join(root, QUIRKYD_LOCK_FILE_NAME))).toBe(true)
  })

  it('yields without running quit writers when another instance holds the runtime lock', async () => {
    vi.useFakeTimers()
    const exited = new Error('process exited')
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw exited
    })
    const quit = vi.fn()
    const handle = await startQuirkydWithHost(dataRoot(), async () => ({}), quit)
    try {
      const record = readQuirkydInstanceLockRecord(handle.instance.lockPath)
      const successor = { ...record, nonce: 'new-owner' }
      writeFileSync(handle.instance.lockPath, JSON.stringify(successor))
      expect(() => vi.advanceTimersByTime(60_000)).toThrow(exited)
      expect(exit).toHaveBeenCalledWith(SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE)
      expect(quit).not.toHaveBeenCalled()
      expect(readQuirkydInstanceLockRecord(handle.instance.lockPath)).toEqual(successor)
    } finally {
      await handle.stop()
      exit.mockRestore()
      vi.useRealTimers()
    }
  })

  // Only a client's managed launch (an SSH host) has a desktop that can opt in to serve its CLI.
  it.each([
    [
      'a managed launch',
      { [QUIRKYD_MANAGED_ACTIVATION_ROOT_ENV]: '/home/me/.quirky-server' },
      true
    ],
    ['a server the user started', {}, false]
  ])('takes desktop browser bridge commands only for %s', async (_name, env, expected) => {
    vi.stubEnv(QUIRKYD_MANAGED_ACTIVATION_ROOT_ENV, env[QUIRKYD_MANAGED_ACTIVATION_ROOT_ENV] ?? '')
    try {
      const handle = await startQuirkydWithHost(
        dataRoot(),
        async () => ({}),
        () => {}
      )
      expect(isDesktopBrowserBridgeHostEnabled()).toBe(expected)
      await handle.stop()
      expect(isDesktopBrowserBridgeHostEnabled()).toBe(false)
    } finally {
      vi.unstubAllEnvs()
    }
  })
})
