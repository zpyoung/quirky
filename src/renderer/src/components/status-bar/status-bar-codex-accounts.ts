import type { GlobalSettings } from '../../../../shared/global-settings-types'
import type { CodexRateLimitAccountsState } from '../../../../shared/managed-account-types'
import { translate } from '@/i18n/i18n'
import { getCodexAccountDisplayLabel } from '@/lib/codex-account-display-label'
import type { CodexStatusSwitchTarget } from './status-bar-switch-targets'

export function getCodexStatusActiveId(state: CodexRateLimitAccountsState): string | null {
  return state.activeAccountIdsByRuntime?.host ?? state.activeAccountId ?? null
}

export function buildCodexStatusSwitchTargets(
  state: CodexRateLimitAccountsState
): CodexStatusSwitchTarget[] {
  const activeId = getCodexStatusActiveId(state)
  return [
    {
      id: null,
      label: translate('auto.components.status.bar.StatusBar.c676918adc', 'System default'),
      active: activeId === null
    },
    ...state.accounts.map((account) => ({
      id: account.id,
      label: getCodexAccountDisplayLabel(account, state.accounts),
      active: account.id === activeId
    }))
  ]
}

function getCodexStatusAccountsFromSettings(
  settings: GlobalSettings | null | undefined
): CodexRateLimitAccountsState | null {
  if (!settings) {
    return null
  }
  return {
    accounts: settings.codexManagedAccounts
      .map((account) => ({
        id: account.id,
        email: account.email,
        managedHomeRuntime: account.managedHomeRuntime ?? 'host',
        providerAccountId: account.providerAccountId ?? null,
        workspaceLabel: account.workspaceLabel ?? null,
        workspaceAccountId: account.workspaceAccountId ?? null,
        createdAt: account.createdAt,
        updatedAt: account.updatedAt,
        lastAuthenticatedAt: account.lastAuthenticatedAt
      }))
      .sort((a, b) => b.updatedAt - a.updatedAt),
    activeAccountId:
      settings.activeCodexManagedAccountIdsByRuntime?.host ??
      settings.activeCodexManagedAccountId ??
      null,
    activeAccountIdsByRuntime: {
      host:
        settings.activeCodexManagedAccountIdsByRuntime?.host ??
        settings.activeCodexManagedAccountId ??
        null,
      wsl: { ...settings.activeCodexManagedAccountIdsByRuntime?.wsl }
    }
  }
}

/** `ownerEnvironmentId` is the server owning the shown accounts; `null` is this desktop. */
export function resolveCodexStatusAccountState(
  settings: GlobalSettings | null | undefined,
  runtimeState: CodexRateLimitAccountsState,
  ownerEnvironmentId: string | null
): CodexRateLimitAccountsState {
  if (ownerEnvironmentId) {
    return runtimeState
  }
  return getCodexStatusAccountsFromSettings(settings) ?? runtimeState
}
