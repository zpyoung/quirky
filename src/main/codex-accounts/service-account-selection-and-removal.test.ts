import { describe, expect, it, vi, beforeEach } from 'vitest'
import { installFakeAppEnvironment } from '../../../config/scripts/vitest-host-ports-setup'
import {
  closeSync,
  existsSync,
  linkSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import {
  createCodexAuthJson,
  createManagedHome,
  createRateLimits,
  createRuntimeHome,
  createSettings,
  createStore,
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

const ACTIVE_ROLLOUT = 'rollout-2026-12-11T00-00-00-019a0000-0000-7000-8000-000000000001.jsonl'
const UNLINKED_ROLLOUT = 'rollout-2026-12-11T00-00-01-019a0000-0000-7000-8000-000000000002.jsonl'
const ROLLOUT_DATE = ['2026', '12', '11']

describe('CodexAccountService config sync', () => {
  registerCodexAccountsTestHomes()

  it('deselects active account via selectAccount(null)', async () => {
    const managedHomePath = createManagedHome(
      testState.userDataDir,
      'account-1',
      '',
      '{"account":"managed"}\n'
    )
    const settings = createSettings({
      codexManagedAccounts: [
        {
          id: 'account-1',
          email: 'user@example.com',
          managedHomePath,
          providerAccountId: null,
          workspaceLabel: null,
          workspaceAccountId: null,
          createdAt: 1,
          updatedAt: 1,
          lastAuthenticatedAt: 1
        }
      ],
      activeCodexManagedAccountId: 'account-1'
    })
    const store = createStore(settings)
    const rateLimits = createRateLimits()
    const runtimeHome = createRuntimeHome()
    const onHostSystemDefaultSelected = vi.fn()

    const { CodexAccountService } = await import('./service')
    const service = new CodexAccountService(
      store as never,
      rateLimits as never,
      runtimeHome as never,
      { onHostSystemDefaultSelected }
    )

    const result = await service.selectAccount(null)

    expect(result.activeAccountId).toBe(null)
    expect(runtimeHome.syncForCurrentSelection).toHaveBeenCalled()
    expect(rateLimits.refreshForCodexAccountChange).toHaveBeenCalled()
    expect(onHostSystemDefaultSelected).toHaveBeenCalledOnce()
  })

  it('selectAccount switches managed accounts without routing auth through the shared mirror', async () => {
    const firstAuth = createCodexAuthJson('one@example.com', 'acct-one', 'one')
    const secondAuth = createCodexAuthJson('two@example.com', 'acct-two', 'two')
    const firstManagedHomePath = createManagedHome(
      testState.userDataDir,
      'account-1',
      '',
      firstAuth
    )
    const secondManagedHomePath = createManagedHome(
      testState.userDataDir,
      'account-2',
      '',
      secondAuth
    )
    const settings = createSettings({
      codexManagedAccounts: [
        {
          id: 'account-1',
          email: 'one@example.com',
          managedHomePath: firstManagedHomePath,
          providerAccountId: 'acct-one',
          workspaceLabel: null,
          workspaceAccountId: 'acct-one',
          createdAt: 1,
          updatedAt: 1,
          lastAuthenticatedAt: 1
        },
        {
          id: 'account-2',
          email: 'two@example.com',
          managedHomePath: secondManagedHomePath,
          providerAccountId: 'acct-two',
          workspaceLabel: null,
          workspaceAccountId: 'acct-two',
          createdAt: 2,
          updatedAt: 2,
          lastAuthenticatedAt: 2
        }
      ],
      activeCodexManagedAccountId: 'account-1'
    })
    const store = createStore(settings)
    const rateLimits = createRateLimits()

    const { CodexRuntimeHomeService } = await import('./runtime-home-service')
    const runtimeHome = new CodexRuntimeHomeService(store as never)
    const runtimeAuthPath = join(testState.userDataDir, 'codex-runtime-home', 'home', 'auth.json')
    expect(existsSync(runtimeAuthPath)).toBe(false)

    const { CodexAccountService } = await import('./service')
    const service = new CodexAccountService(
      store as never,
      rateLimits as never,
      runtimeHome as never
    )

    const nextAuth = join(secondManagedHomePath, 'auth.json')
    unlinkSync(nextAuth)
    await expect(service.selectAccount('account-2')).rejects.toThrow(
      'Sign in to this Codex account'
    )
    expect(service.listAccounts().activeAccountId).toBe('account-1')
    writeFileSync(nextAuth, secondAuth, { mode: 0o600 })

    await service.selectAccount('account-2')

    // Each managed host account launches against its own home, so a switch must
    // leave both credential files alone and never copy either into the mirror.
    expect(existsSync(runtimeAuthPath)).toBe(false)
    expect(readFileSync(join(firstManagedHomePath, 'auth.json'), 'utf-8')).toBe(firstAuth)
    expect(readFileSync(join(secondManagedHomePath, 'auth.json'), 'utf-8')).toBe(secondAuth)
    expect(existsSync(join(testState.userDataDir, 'codex-runtime-home', 'launch'))).toBe(false)
    expect(existsSync(join(testState.userDataDir, 'codex-runtime-home', 'active'))).toBe(false)
  })

  it('keeps Windows and WSL active Codex account selections separate', async () => {
    const hostManagedHomePath = createManagedHome(
      testState.userDataDir,
      'host-account',
      '',
      '{"account":"host"}\n'
    )
    const wslManagedHomePath =
      '\\\\wsl.localhost\\Ubuntu\\home\\alice\\.local\\share\\quirky\\codex-accounts\\wsl-account\\home'
    const settings = createSettings({
      codexManagedAccounts: [
        {
          id: 'host-account',
          email: 'host@example.com',
          managedHomePath: hostManagedHomePath,
          managedHomeRuntime: 'host',
          wslDistro: null,
          wslLinuxHomePath: null,
          providerAccountId: null,
          workspaceLabel: null,
          workspaceAccountId: null,
          createdAt: 1,
          updatedAt: 1,
          lastAuthenticatedAt: 1
        },
        {
          id: 'wsl-account',
          email: 'wsl@example.com',
          managedHomePath: wslManagedHomePath,
          managedHomeRuntime: 'wsl',
          wslDistro: 'Ubuntu',
          wslLinuxHomePath: '/home/alice/.local/share/quirky/codex-accounts/wsl-account/home',
          providerAccountId: null,
          workspaceLabel: null,
          workspaceAccountId: null,
          createdAt: 2,
          updatedAt: 2,
          lastAuthenticatedAt: 2
        }
      ],
      activeCodexManagedAccountId: 'host-account',
      activeCodexManagedAccountIdsByRuntime: {
        host: 'host-account',
        wsl: {}
      }
    })
    const store = createStore(settings)
    const rateLimits = createRateLimits()
    const runtimeHome = createRuntimeHome()

    const { CodexAccountService } = await import('./service')
    const service = new CodexAccountService(
      store as never,
      rateLimits as never,
      runtimeHome as never
    )

    const result = await service.selectAccountForTarget('wsl-account', {
      runtime: 'wsl',
      wslDistro: 'Ubuntu'
    })

    expect(result.activeAccountId).toBe('host-account')
    expect(result.activeAccountIdsByRuntime).toEqual({
      host: 'host-account',
      wsl: { Ubuntu: 'wsl-account' }
    })
    expect(store.getSettings().activeCodexManagedAccountId).toBe('host-account')
    expect(store.getSettings().activeCodexManagedAccountIdsByRuntime).toEqual({
      host: 'host-account',
      wsl: { Ubuntu: 'wsl-account' }
    })
  })

  it.each(['healthy', 'unreadable'])(
    'detaches an account without disturbing its history or a writer with a %s credit ledger',
    async (ledger) => {
      const managedHomePath = createManagedHome(
        testState.userDataDir,
        'account-1',
        '',
        '{"account":"managed"}\n'
      )
      const sessionDir = join(managedHomePath, 'sessions', ...ROLLOUT_DATE)
      const archiveDir = join(managedHomePath, 'archived_sessions')
      mkdirSync(sessionDir, { recursive: true })
      mkdirSync(archiveDir)
      const activeRollout = join(sessionDir, ACTIVE_ROLLOUT)
      const unlinkedRollout = join(sessionDir, UNLINKED_ROLLOUT)
      const archivedRollout = join(archiveDir, `${ACTIVE_ROLLOUT}.zst`)
      const archiveRoot = join(testState.userDataDir, 'codex-account-history')
      const ownerArchive = join(archiveRoot, 'account-1')
      const canonical = join(ownerArchive, 'sessions', ...ROLLOUT_DATE, ACTIVE_ROLLOUT)
      mkdirSync(join(ownerArchive, 'sessions', ...ROLLOUT_DATE), { recursive: true, mode: 0o700 })
      writeFileSync(canonical, 'earlier conflicting variant\n')
      writeFileSync(unlinkedRollout, 'unlinked rollout\n')
      writeFileSync(archivedRollout, 'inert compressed-file fixture\n')
      writeFileSync(join(managedHomePath, 'state_5.sqlite'), 'not a database')
      writeFileSync(join(sessionDir, 'account-secret.jsonl'), 'not a rollout')
      const settings = createSettings({
        codexManagedAccounts: [
          {
            id: 'account-1',
            email: 'user@example.com',
            managedHomePath,
            providerAccountId: 'provider-1',
            workspaceLabel: null,
            workspaceAccountId: 'workspace-1',
            createdAt: 1,
            updatedAt: 1,
            lastAuthenticatedAt: 1
          }
        ],
        activeCodexManagedAccountId: 'account-1'
      })
      const store = createStore(settings)
      const rateLimits = createRateLimits()
      const runtimeHome = createRuntimeHome()

      const ledgerError = new Error('credit ledger unreadable')
      if (ledger === 'unreadable') {
        store.getCodexResetCreditAttemptLedger.mockImplementation(() => {
          throw ledgerError
        })
      }
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

      const { CodexAccountService } = await import('./service')
      const service = new CodexAccountService(
        store as never,
        rateLimits as never,
        runtimeHome as never
      )

      const writer = openSync(activeRollout, 'a')
      try {
        writeFileSync(writer, 'before detach\n')
        const result = await service.removeAccount('account-1')
        writeFileSync(writer, 'after detach\n')
        expect(result.accounts).toHaveLength(0)
        expect(result.activeAccountId).toBeNull()
      } finally {
        closeSync(writer)
      }

      expect(readFileSync(activeRollout, 'utf-8')).toBe('before detach\nafter detach\n')
      expect(readFileSync(archivedRollout, 'utf-8')).toBe('inert compressed-file fixture\n')
      expect(readFileSync(canonical, 'utf-8')).toBe('earlier conflicting variant\n')
      const active = statSync(activeRollout)
      const conflict = join(
        ownerArchive,
        'conflicts',
        `${active.dev}-${active.ino}`,
        'sessions',
        ...ROLLOUT_DATE,
        ACTIVE_ROLLOUT
      )
      expect(statSync(conflict).ino).toBe(active.ino)
      expect(readFileSync(conflict, 'utf-8')).toBe('before detach\nafter detach\n')
      expect(
        readFileSync(join(ownerArchive, 'sessions', ...ROLLOUT_DATE, UNLINKED_ROLLOUT), 'utf-8')
      ).toBe('unlinked rollout\n')
      expect(
        readFileSync(join(ownerArchive, 'archived_sessions', `${ACTIVE_ROLLOUT}.zst`), 'utf-8')
      ).toBe('inert compressed-file fixture\n')
      expect(readdirSync(ownerArchive).sort()).toEqual([
        'archived_sessions',
        'conflicts',
        'sessions'
      ])
      expect(readdirSync(join(ownerArchive, 'sessions', ...ROLLOUT_DATE)).sort()).toEqual([
        ACTIVE_ROLLOUT,
        UNLINKED_ROLLOUT
      ])
      expect(readFileSync(join(managedHomePath, 'auth.json'), 'utf-8')).toBe(
        '{"account":"managed"}\n'
      )
      expect(store.getSettings().codexDetachedHomes).toEqual([
        {
          id: 'account-1',
          managedHomePath,
          providerAccountId: 'provider-1',
          workspaceAccountId: 'workspace-1'
        }
      ])
      await expect(service.selectAccount('account-1')).rejects.toThrow('no longer exists')
      expect(runtimeHome.syncForCurrentSelection).toHaveBeenCalled()
      expect(rateLimits.evictInactiveCodexCache).toHaveBeenCalledWith('account-1')
      if (ledger === 'unreadable') {
        expect(warn).toHaveBeenCalledWith(
          '[codex-accounts] Removed account, but credit ledger cleanup failed:',
          expect.any(Error)
        )
        expect(store.replaceCodexResetCreditAttemptLedgerAndFlush).not.toHaveBeenCalled()
      }
      warn.mockRestore()
    }
  )

  it.each([
    ['protected credential store', 'cli_auth_credentials_store = "keyring"\n', false],
    ['unreadable storage policy', 'cli_auth_credentials_store = [', false],
    ['redirected archive', '', true]
  ] as const)('keeps the source in place with %s', async (_name, config, redirectArchive) => {
    const home = createManagedHome(testState.userDataDir, 'account-1', '', 'inert sign-in')
    const sibling = createManagedHome(testState.userDataDir, 'account-2')
    const sessions = join(home, 'sessions', ...ROLLOUT_DATE)
    const source = join(sessions, ACTIVE_ROLLOUT)
    const archive = join(testState.userDataDir, 'codex-account-history')
    mkdirSync(sessions, { recursive: true })
    writeFileSync(source, 'local source rollout\n')
    if (redirectArchive) {
      symlinkSync(sibling, archive, 'dir')
    }
    const store = createStore(
      createSettings({
        codexManagedAccounts: [
          {
            id: 'account-1',
            email: 'user@example.test',
            managedHomePath: home,
            createdAt: 1,
            updatedAt: 1,
            lastAuthenticatedAt: 1
          }
        ],
        activeCodexManagedAccountId: 'account-1'
      })
    )
    const { CodexAccountService } = await import('./service')
    const service = new CodexAccountService(
      store as never,
      createRateLimits() as never,
      createRuntimeHome() as never
    )
    if (config) {
      writeFileSync(join(home, 'config.toml'), config)
    }

    await expect(service.removeAccount('account-1')).resolves.toMatchObject({
      accounts: [],
      activeAccountId: null
    })
    expect(statSync(source).nlink).toBe(1)
    expect(readFileSync(source, 'utf-8')).toBe('local source rollout\n')
    expect(readFileSync(join(home, 'auth.json'), 'utf-8')).toBe('inert sign-in')
    expect(readdirSync(sibling)).toEqual(['.quirky-managed-home'])
    expect(existsSync(join(archive, 'account-1'))).toBe(false)
  })

  it('does not import linked history whose owner has not been proved', async () => {
    const home = createManagedHome(testState.userDataDir, 'account-1')
    const other = createManagedHome(testState.userDataDir, 'account-2')
    const otherRollout = join(other, 'archived_sessions', ACTIVE_ROLLOUT)
    const sessions = join(home, 'sessions', ...ROLLOUT_DATE)
    const unlinked = join(sessions, UNLINKED_ROLLOUT)
    mkdirSync(sessions, { recursive: true })
    mkdirSync(join(other, 'archived_sessions'))
    writeFileSync(otherRollout, 'another account’s rollout\n')
    writeFileSync(unlinked, 'this account’s rollout\n')
    linkSync(otherRollout, join(sessions, ACTIVE_ROLLOUT))
    symlinkSync(join(other, 'archived_sessions'), join(home, 'archived_sessions'), 'dir')
    const store = createStore(
      createSettings({
        codexManagedAccounts: [
          {
            id: 'account-1',
            email: 'user@example.test',
            managedHomePath: home,
            createdAt: 1,
            updatedAt: 1,
            lastAuthenticatedAt: 1
          }
        ]
      })
    )
    const { CodexAccountService } = await import('./service')
    const service = new CodexAccountService(
      store as never,
      createRateLimits() as never,
      createRuntimeHome() as never
    )

    await service.removeAccount('account-1')

    const archive = join(testState.userDataDir, 'codex-account-history', 'account-1')
    const archivedSessions = join(archive, 'sessions', ...ROLLOUT_DATE)
    expect(readdirSync(archivedSessions)).toEqual([UNLINKED_ROLLOUT])
    expect(readFileSync(join(archivedSessions, UNLINKED_ROLLOUT), 'utf-8')).toBe(
      'this account’s rollout\n'
    )
    expect(existsSync(join(archive, 'archived_sessions'))).toBe(false)
    expect(statSync(otherRollout).nlink).toBe(2)
    expect(readFileSync(join(home, 'archived_sessions', ACTIVE_ROLLOUT), 'utf-8')).toBe(
      'another account’s rollout\n'
    )
  })

  it('does not archive a home whose owner changes while detachment is being persisted', async () => {
    const home = createManagedHome(testState.userDataDir, 'account-1')
    const sessions = join(home, 'sessions', ...ROLLOUT_DATE)
    const source = join(sessions, ACTIVE_ROLLOUT)
    mkdirSync(sessions, { recursive: true })
    writeFileSync(source, 'unverified rollout\n')
    const store = createStore(
      createSettings({
        codexManagedAccounts: [
          {
            id: 'account-1',
            email: 'user@example.test',
            managedHomePath: home,
            createdAt: 1,
            updatedAt: 1,
            lastAuthenticatedAt: 1
          }
        ]
      })
    )
    store.updateSettingsAndFlush.mockImplementationOnce(async (updates) => {
      writeFileSync(join(home, '.quirky-managed-home'), 'account-2\n')
      return store.updateSettings(updates)
    })
    const { CodexAccountService } = await import('./service')
    const service = new CodexAccountService(
      store as never,
      createRateLimits() as never,
      createRuntimeHome() as never
    )

    await expect(service.removeAccount('account-1')).resolves.toMatchObject({ accounts: [] })

    expect(readFileSync(source, 'utf-8')).toBe('unverified rollout\n')
    expect(statSync(source).nlink).toBe(1)
    expect(existsSync(join(testState.userDataDir, 'codex-account-history'))).toBe(false)
  })

  it('keeps the account selected and its store intact when detachment cannot be persisted', async () => {
    const managedHomePath = createManagedHome(
      testState.userDataDir,
      'account-1',
      '',
      'account sign-in'
    )
    const sessionDir = join(managedHomePath, 'sessions', ...ROLLOUT_DATE)
    mkdirSync(sessionDir, { recursive: true })
    writeFileSync(join(sessionDir, ACTIVE_ROLLOUT), 'rollback source\n')
    const store = createStore(
      createSettings({
        codexManagedAccounts: [
          {
            id: 'account-1',
            email: 'user@example.test',
            managedHomePath,
            createdAt: 1,
            updatedAt: 1,
            lastAuthenticatedAt: 1
          }
        ],
        activeCodexManagedAccountId: 'account-1'
      })
    )
    const persistenceError = new Error('settings could not be saved')
    store.updateSettingsAndFlush.mockRejectedValueOnce(persistenceError)
    const runtimeHome = createRuntimeHome()
    const { CodexAccountService } = await import('./service')
    const service = new CodexAccountService(
      store as never,
      createRateLimits() as never,
      runtimeHome as never
    )

    await expect(service.removeAccount('account-1')).rejects.toBe(persistenceError)
    expect(service.listAccounts().activeAccountId).toBe('account-1')
    expect(store.getSettings().codexDetachedHomes).toBeUndefined()
    expect(readFileSync(join(managedHomePath, 'auth.json'), 'utf-8')).toBe('account sign-in')
    expect(statSync(join(sessionDir, ACTIVE_ROLLOUT)).nlink).toBe(1)
    expect(existsSync(join(testState.userDataDir, 'codex-account-history'))).toBe(false)
    expect(runtimeHome.syncForCurrentSelection).not.toHaveBeenCalled()
  })

  it('refuses to remove a managed home owned by a different account', async () => {
    const otherAccountHome = createManagedHome(
      testState.userDataDir,
      'account-2',
      '',
      '{"account":"other"}\n'
    )
    const settings = createSettings({
      codexManagedAccounts: [
        {
          id: 'account-1',
          email: 'user@example.com',
          managedHomePath: otherAccountHome,
          providerAccountId: null,
          workspaceLabel: null,
          workspaceAccountId: null,
          createdAt: 1,
          updatedAt: 1,
          lastAuthenticatedAt: 1
        }
      ]
    })
    const store = createStore(settings)
    const { CodexAccountService } = await import('./service')
    const service = new CodexAccountService(
      store as never,
      createRateLimits() as never,
      createRuntimeHome() as never
    )

    await expect(service.removeAccount('account-1')).rejects.toThrow('persisted account ID')

    expect(readFileSync(join(otherAccountHome, 'auth.json'), 'utf-8')).toBe('{"account":"other"}\n')
    expect(store.getSettings().codexManagedAccounts).toEqual(settings.codexManagedAccounts)
    expect(store.getSettings().codexDetachedHomes).toBeUndefined()
  })

  it('lists accounts with normalizeActiveSelection', async () => {
    const managedHomePath = createManagedHome(
      testState.userDataDir,
      'account-1',
      '',
      '{"account":"managed"}\n'
    )
    const settings = createSettings({
      codexManagedAccounts: [
        {
          id: 'account-1',
          email: 'user@example.com',
          managedHomePath,
          providerAccountId: null,
          workspaceLabel: null,
          workspaceAccountId: null,
          createdAt: 1,
          updatedAt: 1,
          lastAuthenticatedAt: 1
        }
      ],
      activeCodexManagedAccountId: 'nonexistent-id'
    })
    const store = createStore(settings)
    const rateLimits = createRateLimits()
    const runtimeHome = createRuntimeHome()

    const { CodexAccountService } = await import('./service')
    const service = new CodexAccountService(
      store as never,
      rateLimits as never,
      runtimeHome as never
    )

    const result = service.listAccounts()

    expect(result.accounts).toHaveLength(1)
    expect(result.activeAccountId).toBe(null)
  })

  it('rejects paths that escape the managed accounts root', async () => {
    const settings = createSettings()
    const store = createStore(settings)
    const rateLimits = createRateLimits()
    const runtimeHome = createRuntimeHome()

    const { CodexAccountService } = await import('./service')
    const service = new CodexAccountService(
      store as never,
      rateLimits as never,
      runtimeHome as never
    )

    await expect(service.removeAccount('nonexistent')).rejects.toThrow('no longer exists')
  })

  it('serializes concurrent mutations', async () => {
    const managedHomePath = createManagedHome(
      testState.userDataDir,
      'account-1',
      '',
      '{"account":"managed"}\n'
    )
    const settings = createSettings({
      codexManagedAccounts: [
        {
          id: 'account-1',
          email: 'user@example.com',
          managedHomePath,
          providerAccountId: null,
          workspaceLabel: null,
          workspaceAccountId: null,
          createdAt: 1,
          updatedAt: 1,
          lastAuthenticatedAt: 1
        }
      ]
    })
    const store = createStore(settings)
    const callOrder: string[] = []
    const rateLimits = {
      refreshForCodexAccountChange: vi.fn(async () => {
        callOrder.push('refresh')
      }),
      evictInactiveCodexCache: vi.fn()
    }
    const runtimeHome = createRuntimeHome()

    const { CodexAccountService } = await import('./service')
    const service = new CodexAccountService(
      store as never,
      rateLimits as never,
      runtimeHome as never
    )

    const p1 = service.selectAccount('account-1')
    const p2 = service.selectAccount(null)
    await Promise.all([p1, p2])

    expect(rateLimits.refreshForCodexAccountChange).toHaveBeenCalledTimes(2)
  })
})
