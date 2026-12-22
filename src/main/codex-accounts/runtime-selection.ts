import type { GlobalSettings } from '../../shared/global-settings-types'
import type {
  CodexManagedAccount,
  CodexManagedAccountRuntimeSelection
} from '../../shared/managed-account-types'
// Why: the renderer's switch-time lane guard has to key panes the same way a
// launch does, so the lane vocabulary lives in shared rather than in main.

export { getCodexSelectionLaneKey } from '../../shared/codex-selection-lane'
export type { CodexAccountSelectionTarget } from '../../shared/codex-selection-lane'

export function normalizeCodexRuntimeSelection(
  settings: Partial<
    Pick<GlobalSettings, 'activeCodexManagedAccountId' | 'activeCodexManagedAccountIdsByRuntime'>
  >
): CodexManagedAccountRuntimeSelection {
  return {
    host:
      settings.activeCodexManagedAccountIdsByRuntime?.host ??
      settings.activeCodexManagedAccountId ??
      null,
    // Why empty: saved profiles can still carry per-distro selections, which nothing honours.
    wsl: {}
  }
}

export function getSelectedCodexAccountIdForTarget(
  settings: Pick<
    GlobalSettings,
    'activeCodexManagedAccountId' | 'activeCodexManagedAccountIdsByRuntime'
  >
): string | null {
  return normalizeCodexRuntimeSelection(settings).host
}

export function setSelectedCodexAccountIdForTarget(
  selection: CodexManagedAccountRuntimeSelection,
  accountId: string | null
): CodexManagedAccountRuntimeSelection {
  return { host: accountId, wsl: selection.wsl }
}

export function removeCodexAccountIdFromSelection(
  selection: CodexManagedAccountRuntimeSelection,
  accountId: string
): CodexManagedAccountRuntimeSelection {
  return {
    host: selection.host === accountId ? null : selection.host,
    wsl: selection.wsl
  }
}

export function pruneInvalidCodexRuntimeSelection(
  selection: CodexManagedAccountRuntimeSelection,
  accounts: CodexManagedAccount[]
): CodexManagedAccountRuntimeSelection {
  return {
    host: accounts.some((account) => account.id === selection.host) ? selection.host : null,
    wsl: selection.wsl
  }
}
