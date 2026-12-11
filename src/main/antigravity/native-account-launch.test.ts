import { beforeEach, describe, expect, it, vi } from 'vitest'
import { prepareAntigravityAccountForLaunch } from './native-account-launch'
import { createEncryptedAntigravityAccountStore } from './native-account-store'
import { getAntigravityAccountService } from './native-account-host'

const { prepareForLaunch } = vi.hoisted(() => ({ prepareForLaunch: vi.fn() }))
vi.mock('../../shared/app-environment', () => ({
  getAppEnvironment: () => ({ getPath: () => '/task/home' })
}))
vi.mock('./native-account-store', () => ({ createEncryptedAntigravityAccountStore: vi.fn() }))
vi.mock('./native-account-host', () => ({
  getAntigravityAccountVaultPath: () => '/task/vault',
  getAntigravityAccountService: vi.fn(() => ({ prepareForLaunch }))
}))

beforeEach(() => {
  vi.mocked(getAntigravityAccountService).mockClear()
  vi.mocked(createEncryptedAntigravityAccountStore)
    .mockReset()
    .mockReturnValue({
      read: () => ({ accounts: [], selectedAccountId: 'selected' }),
      write: vi.fn()
    })
  prepareForLaunch.mockReset().mockResolvedValue(undefined)
})

describe('native account verification before agy launch', () => {
  it('checks the selected native account before a new host agy launch', async () => {
    await prepareAntigravityAccountForLaunch({
      launchAgent: 'antigravity',
      env: { HOME: '/task/home' }
    })
    expect(prepareForLaunch).toHaveBeenCalledOnce()
  })

  it('recognizes the ordinary agy executable through the shared command recognizer', async () => {
    await prepareAntigravityAccountForLaunch({
      command: 'agy --conversation synthetic',
      env: { HOME: '/task/home' }
    })
    expect(prepareForLaunch).toHaveBeenCalledOnce()
  })

  it.each([
    ['agy', true],
    ["agy '--mode' 'accept-edits'", true],
    ["agy --conversation 'session-id'", false],
    ['agy --gemini-dir other-home', false],
    ['agy -p "prompt"', false],
    ['agy && other-command', false]
  ] as const)(
    'only considers a simple fresh host command for auto-switch: %s',
    async (command, allowed) => {
      await prepareAntigravityAccountForLaunch({
        launchAgent: 'antigravity',
        command,
        hostOwnedFreshLaunch: true,
        env: { HOME: '/task/home' }
      })
      if (allowed) {
        expect(prepareForLaunch).toHaveBeenCalledWith(true)
      } else {
        expect(prepareForLaunch).toHaveBeenCalledWith()
      }
    }
  )

  it('preserves owning-host and distro boundaries without reading client credentials', async () => {
    await prepareAntigravityAccountForLaunch({
      launchAgent: 'antigravity',
      command: 'agy',
      connectionId: 'ssh-owner',
      hostOwnedFreshLaunch: true
    })
    await prepareAntigravityAccountForLaunch({ launchAgent: 'antigravity', isWsl: true })
    await prepareAntigravityAccountForLaunch({ launchAgent: 'codex' })
    expect(createEncryptedAntigravityAccountStore).not.toHaveBeenCalled()
    expect(getAntigravityAccountService).not.toHaveBeenCalled()
  })

  it('does not read native credentials when no account selection exists', async () => {
    vi.mocked(createEncryptedAntigravityAccountStore).mockReturnValueOnce({
      read: () => ({ accounts: [], selectedAccountId: null }),
      write: vi.fn()
    })
    await prepareAntigravityAccountForLaunch({ launchAgent: 'antigravity' })
    expect(getAntigravityAccountService).not.toHaveBeenCalled()
  })

  it('refuses to launch when the saved account cannot be checked', async () => {
    vi.mocked(createEncryptedAntigravityAccountStore).mockReturnValueOnce({
      read: () => {
        throw new Error('vault could not be read')
      },
      write: vi.fn()
    })
    await expect(
      prepareAntigravityAccountForLaunch({ launchAgent: 'antigravity' })
    ).rejects.toThrow('vault could not be read')
    expect(prepareForLaunch).not.toHaveBeenCalled()
  })

  it('blocks a launch using an overridden credential home without silently replacing its account', async () => {
    await expect(
      prepareAntigravityAccountForLaunch({
        launchAgent: 'antigravity',
        env: { HOME: '/other/authority' }
      })
    ).rejects.toThrow('different credential authority')
    expect(prepareForLaunch).not.toHaveBeenCalled()
  })

  it('propagates failed native identity verification so the PTY cannot launch as another account', async () => {
    prepareForLaunch.mockRejectedValue(new Error('native identity changed'))
    await expect(
      prepareAntigravityAccountForLaunch({
        launchAgent: 'antigravity',
        env: { HOME: '/task/home' }
      })
    ).rejects.toThrow('native identity changed')
  })

  it('rejects deleting the credential home before launch', async () => {
    await expect(
      prepareAntigravityAccountForLaunch({ launchAgent: 'antigravity', envToDelete: ['HOME'] })
    ).rejects.toThrow('different credential authority')
    expect(prepareForLaunch).not.toHaveBeenCalled()
  })

  it('does not merge removed authority detectors back into a complete launch environment', async () => {
    vi.stubEnv('SSH_CLIENT', 'task-host')
    try {
      await expect(
        prepareAntigravityAccountForLaunch({
          launchAgent: 'antigravity',
          env: { HOME: '/task/home' },
          envIsComplete: true
        })
      ).rejects.toThrow('different credential authority')
      expect(prepareForLaunch).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllEnvs()
    }
  })
})
