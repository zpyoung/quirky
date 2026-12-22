import type { GlobalSettings } from '../../shared/global-settings-types'
import type {
  ClaudeManagedAccount,
  ClaudeManagedAccountRuntimeSelection
} from '../../shared/managed-account-types'

export type ClaudeAccountSelectionTarget = {
  runtime?: 'host' | 'wsl'
}

/** The persisted per-runtime map also carries a `wsl` entry from older profiles; it is read as empty. */
export function normalizeClaudeRuntimeSelection(
  settings: Partial<
    Pick<GlobalSettings, 'activeClaudeManagedAccountId' | 'activeClaudeManagedAccountIdsByRuntime'>
  >
): ClaudeManagedAccountRuntimeSelection {
  return claudeHostSelection(
    settings.activeClaudeManagedAccountIdsByRuntime?.host ??
      settings.activeClaudeManagedAccountId ??
      null
  )
}

export function claudeHostSelection(
  accountId: string | null
): ClaudeManagedAccountRuntimeSelection {
  return { host: accountId, wsl: {} }
}

export function getSelectedClaudeAccountId(
  settings: Partial<
    Pick<GlobalSettings, 'activeClaudeManagedAccountId' | 'activeClaudeManagedAccountIdsByRuntime'>
  >
): string | null {
  return normalizeClaudeRuntimeSelection(settings).host
}

export function removeClaudeAccountIdFromSelection(
  selection: ClaudeManagedAccountRuntimeSelection,
  accountId: string
): ClaudeManagedAccountRuntimeSelection {
  return claudeHostSelection(selection.host === accountId ? null : selection.host)
}

export function pruneInvalidClaudeRuntimeSelection(
  selection: ClaudeManagedAccountRuntimeSelection,
  accounts: ClaudeManagedAccount[]
): ClaudeManagedAccountRuntimeSelection {
  const hostAccount = selection.host
    ? accounts.find((account) => account.id === selection.host)
    : null
  return claudeHostSelection(
    hostAccount && hostAccount.managedAuthRuntime !== 'wsl' ? selection.host : null
  )
}

export function findClaudeAccount(
  settings: Pick<GlobalSettings, 'claudeManagedAccounts'>,
  accountId: string
): ClaudeManagedAccount | undefined {
  return settings.claudeManagedAccounts.find((account) => account.id === accountId)
}
