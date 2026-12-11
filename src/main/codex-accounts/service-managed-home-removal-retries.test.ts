import { describe, expect, it, vi, beforeEach } from 'vitest'
import { installFakeAppEnvironment } from '../../../config/scripts/vitest-host-ports-setup'
import { existsSync } from 'node:fs'
import {
  createManagedHome,
  registerCodexAccountsTestHomes,
  testState
} from './service-test-harness'

vi.mock('electron', () => ({
  app: {
    getPath: () => testState.userDataDir
  }
}))
beforeEach(() => installFakeAppEnvironment({ getPath: () => testState.userDataDir }))

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof import('node:os')>('node:os') // eslint-disable-line @typescript-eslint/consistent-type-imports -- vi.importActual requires inline import()
  return {
    ...actual,
    homedir: () => testState.fakeHomeDir
  }
})

describe('CodexAccountService config sync', () => {
  registerCodexAccountsTestHomes()

  it('rolls back an unpublished home despite transient locked files', async () => {
    vi.resetModules()
    const actualFs = await vi.importActual<typeof import('node:fs')>('node:fs') // eslint-disable-line @typescript-eslint/consistent-type-imports -- vi.importActual requires inline import()
    const rmSyncSpy = vi.fn(actualFs.rmSync)
    vi.doMock('node:fs', () => ({ ...actualFs, rmSync: rmSyncSpy }))

    try {
      // Why realpath: assertManagedHomePath canonicalizes before rmSync, so the
      // spy sees /private/var-style paths on macOS.
      const managedHomePath = actualFs.realpathSync(
        createManagedHome(testState.userDataDir, 'account-1')
      )
      // Fresh imports capture the filesystem collaborator installed above.
      const { CodexManagedHomeLifecycle } = await import('./codex-managed-home-lifecycle')
      const { CodexManagedHomePath } = await import('./codex-managed-home-path')
      const homes = new CodexManagedHomeLifecycle(new CodexManagedHomePath())
      homes.removeUnlessUnproven(new Error('login did not complete'), managedHomePath, 'account-1')

      expect(existsSync(managedHomePath)).toBe(false)
      const homeRemoval = rmSyncSpy.mock.calls.find(([target]) => target === managedHomePath)
      expect(homeRemoval?.[1]).toMatchObject({
        recursive: true,
        force: true,
        maxRetries: 8,
        retryDelay: 150
      })
    } finally {
      vi.doUnmock('node:fs')
    }
  })

  it('does not throw when managed home removal keeps failing on a held handle', async () => {
    vi.resetModules()
    const actualFs = await vi.importActual<typeof import('node:fs')>('node:fs') // eslint-disable-line @typescript-eslint/consistent-type-imports -- vi.importActual requires inline import()
    let managedHomePath = ''
    const lockedError = Object.assign(new Error('ENOTEMPTY: directory not empty'), {
      code: 'ENOTEMPTY'
    })
    const rmSyncSpy = vi.fn((target: Parameters<typeof actualFs.rmSync>[0], options) => {
      if (target === managedHomePath) {
        throw lockedError
      }
      actualFs.rmSync(target, options)
    })
    vi.doMock('node:fs', () => ({ ...actualFs, rmSync: rmSyncSpy }))
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    try {
      managedHomePath = actualFs.realpathSync(createManagedHome(testState.userDataDir, 'account-1'))
      // Fresh imports capture the filesystem collaborator installed above.
      const { CodexManagedHomeLifecycle } = await import('./codex-managed-home-lifecycle')
      const { CodexManagedHomePath } = await import('./codex-managed-home-path')
      const homes = new CodexManagedHomeLifecycle(new CodexManagedHomePath())
      homes.removeUnlessUnproven(new Error('login did not complete'), managedHomePath, 'account-1')
      expect(existsSync(managedHomePath)).toBe(true)
      expect(warnSpy).toHaveBeenCalledWith(
        '[codex-accounts] Failed to remove managed home:',
        lockedError
      )
    } finally {
      warnSpy.mockRestore()
      vi.doUnmock('node:fs')
    }
  })
})
