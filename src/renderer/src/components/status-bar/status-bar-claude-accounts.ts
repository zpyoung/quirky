import type { GlobalSettings } from '../../../../shared/global-settings-types'
import type { ClaudeRateLimitAccountsState } from '../../../../shared/managed-account-types'
import { translate } from '@/i18n/i18n'
import type { ClaudeStatusSwitchTarget } from './status-bar-switch-targets'

type ClaudeStatusAccount = ClaudeRateLimitAccountsState['accounts'][number]

export function getClaudeStatusActiveId(state: ClaudeRateLimitAccountsState): string | null {
  return state.activeAccountIdsByRuntime?.host ?? state.activeAccountId ?? null
}

export function buildClaudeStatusSwitchTargets(
  state: ClaudeRateLimitAccountsState
): ClaudeStatusSwitchTarget[] {
  const activeId = getClaudeStatusActiveId(state)
  return [
    {
      id: null,
      label: translate('auto.components.status.bar.StatusBar.c676918adc', 'System default'),
      active: activeId === null
    },
    ...state.accounts.map((account) => ({
      id: account.id,
      label: account.displayName ?? account.email,
      active: account.id === activeId,
      ...(account.needsSignIn
        ? {
            disabled: true,
            needsSignIn: true,
            hint: translate('accounts.claude.signInRequired', 'Sign in again to use this account')
          }
        : {})
    }))
  ]
}

function getClaudeStatusAccountsFromSettings(
  settings: GlobalSettings | null | undefined,
  runtimeState: ClaudeRateLimitAccountsState
): ClaudeRateLimitAccountsState | null {
  if (!settings) {
    return null
  }
  // Why: settings carry the fresh selection; host rows own what only the host reads (login, cover).
  const hostRows = new Map(runtimeState.accounts.map((account) => [account.id, account]))
  return {
    accounts: settings.claudeManagedAccounts
      .map(
        (account): ClaudeStatusAccount =>
          hostRows.get(account.id) ?? {
            id: account.id,
            email: account.email,
            managedAuthRuntime: account.managedAuthRuntime ?? 'host',
            authMethod: account.authMethod ?? 'unknown',
            organizationUuid: account.organizationUuid ?? null,
            organizationName: account.organizationName ?? null,
            createdAt: account.createdAt,
            updatedAt: account.updatedAt,
            lastAuthenticatedAt: account.lastAuthenticatedAt
          }
      )
      .sort((a, b) => b.updatedAt - a.updatedAt),
    activeAccountId:
      settings.activeClaudeManagedAccountIdsByRuntime?.host ??
      settings.activeClaudeManagedAccountId ??
      null,
    activeAccountIdsByRuntime: {
      host:
        settings.activeClaudeManagedAccountIdsByRuntime?.host ??
        settings.activeClaudeManagedAccountId ??
        null,
      wsl: { ...settings.activeClaudeManagedAccountIdsByRuntime?.wsl }
    }
  }
}

// Why: with a Remote Quirky Server, local GlobalSettings describe this desktop, not the owner — the server snapshot wins (#7973).

/** `ownerEnvironmentId` is the server owning the shown accounts; `null` is this desktop. */
export function resolveClaudeStatusAccountState(
  settings: GlobalSettings | null | undefined,
  runtimeState: ClaudeRateLimitAccountsState,
  ownerEnvironmentId: string | null
): ClaudeRateLimitAccountsState {
  if (ownerEnvironmentId) {
    return runtimeState
  }
  return getClaudeStatusAccountsFromSettings(settings, runtimeState) ?? runtimeState
}
