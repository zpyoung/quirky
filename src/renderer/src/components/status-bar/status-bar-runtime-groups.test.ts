import { describe, expect, it } from 'vitest'
import { getDefaultSettings } from '../../../../shared/constants'
import type { GlobalSettings } from '../../../../shared/global-settings-types'
import type {
  ClaudeRateLimitAccountsState,
  CodexRateLimitAccountsState
} from '../../../../shared/managed-account-types'
import {
  buildClaudeStatusSwitchTargets,
  resolveClaudeStatusAccountState
} from './status-bar-claude-accounts'
import {
  buildCodexStatusSwitchTargets,
  resolveCodexStatusAccountState
} from './status-bar-codex-accounts'

describe('status bar account switch targets', () => {
  it('keeps same-email accounts independently selectable', () => {
    const state: CodexRateLimitAccountsState = {
      accounts: ['account-a', 'account-b'].map((id) => ({
        id,
        email: 'same@example.com',
        managedHomeRuntime: 'host',
        createdAt: 1,
        updatedAt: 1,
        lastAuthenticatedAt: 1
      })),
      activeAccountId: 'account-b',
      activeAccountIdsByRuntime: { host: 'account-b', wsl: {} }
    }

    expect(buildCodexStatusSwitchTargets(state).slice(1)).toEqual([
      { id: 'account-a', label: 'same@example.com (account-a)', active: false },
      { id: 'account-b', label: 'same@example.com (account-b)', active: true }
    ])
  })

  it("labels Claude rows with their folder's login and keeps one needing sign-in unselectable", () => {
    const summary = (
      id: string,
      email: string,
      extra: Partial<ClaudeRateLimitAccountsState['accounts'][number]> = {}
    ) => ({
      id,
      email,
      managedAuthRuntime: 'host' as const,
      authMethod: 'subscription-oauth' as const,
      createdAt: 1,
      updatedAt: 1,
      lastAuthenticatedAt: 1,
      ...extra
    })
    const runtimeState: ClaudeRateLimitAccountsState = {
      accounts: [
        summary('legacy', 'old@example.test', { needsSignIn: true }),
        summary('relabelled', 'now@example.test')
      ],
      activeAccountId: null,
      activeAccountIdsByRuntime: { host: null, wsl: {} }
    }
    // Local settings carry neither; the switcher must learn both from the host.
    const settings: GlobalSettings = {
      ...getDefaultSettings('/tmp'),
      claudeManagedAccounts: [
        { ...summary('legacy', 'old@example.test'), managedAuthPath: '' },
        { ...summary('relabelled', 'added-as@example.test'), managedAuthPath: '' }
      ],
      activeClaudeManagedAccountId: null,
      activeClaudeManagedAccountIdsByRuntime: { host: null, wsl: {} }
    }
    const state = resolveClaudeStatusAccountState(settings, runtimeState, null)
    const targets = buildClaudeStatusSwitchTargets(state)
    expect(
      targets.map((target) => [target.label, target.disabled ?? false, target.hint ?? null])
    ).toEqual([
      ['System default', false, null],
      ['old@example.test', true, 'Sign in again to use this account'],
      ['now@example.test', false, null]
    ])
  })

  it('prefers the runtime snapshot over local settings accounts when a remote server is active', () => {
    const remoteState: CodexRateLimitAccountsState = {
      accounts: [
        {
          id: 'server-codex-1',
          email: 'server@example.com',
          managedHomeRuntime: 'host',
          providerAccountId: null,
          workspaceLabel: null,
          workspaceAccountId: null,
          createdAt: 1,
          updatedAt: 1,
          lastAuthenticatedAt: 1
        }
      ],
      activeAccountId: 'server-codex-1',
      activeAccountIdsByRuntime: { host: 'server-codex-1', wsl: {} }
    }
    const settings = {
      activeRuntimeEnvironmentId: 'env-1',
      activeCodexManagedAccountId: 'desktop-codex-1',
      activeCodexManagedAccountIdsByRuntime: { host: 'desktop-codex-1', wsl: {} },
      codexManagedAccounts: [
        {
          id: 'desktop-codex-1',
          email: 'desktop@example.com',
          managedHomePath: '/tmp/desktop-codex-1',
          createdAt: 1,
          updatedAt: 1,
          lastAuthenticatedAt: 1
        }
      ]
    } as GlobalSettings

    expect(resolveCodexStatusAccountState(settings, remoteState, 'env-1')).toBe(remoteState)
    // Without a remote owner, settings-derived accounts win as before.
    expect(
      resolveCodexStatusAccountState(settings, remoteState, null).accounts.map(
        (account) => account.id
      )
    ).toEqual(['desktop-codex-1'])
  })

  it('prefers the runtime snapshot for Claude accounts when a remote server is active', () => {
    const remoteState: ClaudeRateLimitAccountsState = {
      accounts: [],
      activeAccountId: null,
      activeAccountIdsByRuntime: { host: null, wsl: {} }
    }
    const settings = {
      activeRuntimeEnvironmentId: 'env-1',
      activeClaudeManagedAccountId: 'desktop-claude-1',
      activeClaudeManagedAccountIdsByRuntime: { host: 'desktop-claude-1', wsl: {} },
      claudeManagedAccounts: [
        {
          id: 'desktop-claude-1',
          email: 'desktop@example.com',
          managedAuthPath: '/tmp/desktop-claude-1',
          authMethod: 'subscription-oauth',
          createdAt: 1,
          updatedAt: 1,
          lastAuthenticatedAt: 1
        }
      ]
    } as GlobalSettings

    expect(resolveClaudeStatusAccountState(settings, remoteState, 'env-1')).toBe(remoteState)
    expect(
      resolveClaudeStatusAccountState(settings, remoteState, null).accounts.map(
        (account) => account.id
      )
    ).toEqual(['desktop-claude-1'])
  })
})
