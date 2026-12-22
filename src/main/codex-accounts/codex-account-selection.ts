import { join } from 'node:path'
import type {
  CodexManagedAccount,
  CodexRateLimitAccountsState,
  CodexSystemDefaultIdentity,
  ProviderAccountPresentationEdit
} from '../../shared/managed-account-types'
import type { Store } from '../persistence'
import {
  applyAccountPresentationEdit,
  compareSavedAccounts
} from '../provider-account-presentation'
import type { RateLimitService } from '../rate-limits/service'
import type { CodexRuntimeHomeService } from './runtime-home-service'
import type { CodexConfigMirror } from './codex-config-mirror'
import type { CodexAccountServiceLifecycle } from './codex-account-service-types'
import { toCodexManagedAccountSummary } from './codex-account-service-types'
import { readStoredCodexCredentialState } from './managed-codex-auth-readiness'
import {
  getSelectedCodexAccountIdForTarget,
  normalizeCodexRuntimeSelection,
  pruneInvalidCodexRuntimeSelection,
  removeCodexAccountIdFromSelection,
  setSelectedCodexAccountIdForTarget,
  type CodexAccountSelectionTarget
} from './runtime-selection'

type CodexAccountSelectionDependencies = {
  store: Store
  rateLimits: RateLimitService
  runtimeHome: CodexRuntimeHomeService
  configMirror: CodexConfigMirror
  lifecycle: CodexAccountServiceLifecycle
  resolveSystemDefault: () => CodexSystemDefaultIdentity
  assertHostOwnership: (home: string, id: string) => string
  removeManagedHome: (candidatePath: string, expectedAccountId: string) => void
  discardResetAttempts: (accountId: string) => Promise<void>
}

export class CodexAccountSelection {
  constructor(private readonly dependencies: CodexAccountSelectionDependencies) {}

  list(): CodexRateLimitAccountsState {
    this.normalizeActiveSelection()
    return this.snapshot()
  }

  snapshot(): CodexRateLimitAccountsState {
    const settings = this.dependencies.store.getSettings()
    return {
      accounts: settings.codexManagedAccounts
        .slice()
        .sort(compareSavedAccounts)
        .map(toCodexManagedAccountSummary),
      activeAccountId: normalizeCodexRuntimeSelection(settings).host,
      activeAccountIdsByRuntime: normalizeCodexRuntimeSelection(settings),
      systemDefault: this.dependencies.resolveSystemDefault()
    }
  }

  requireAccount(accountId: string): CodexManagedAccount {
    const account = this.dependencies.store
      .getSettings()
      .codexManagedAccounts.find((entry) => entry.id === accountId)
    if (!account) {
      throw new Error('That Codex rate limit account no longer exists.')
    }
    return account
  }

  editPresentation(edit: ProviderAccountPresentationEdit): void {
    const { store } = this.dependencies
    const accounts = applyAccountPresentationEdit(store.getSettings().codexManagedAccounts, edit)
    if (accounts) {
      store.updateSettings({ codexManagedAccounts: accounts })
    }
  }

  async remove(accountId: string): Promise<CodexRateLimitAccountsState> {
    const account = this.requireAccount(accountId)
    const settings = this.dependencies.store.getSettings()
    const nextAccounts = settings.codexManagedAccounts.filter((entry) => entry.id !== accountId)
    const nextSelection = removeCodexAccountIdFromSelection(
      normalizeCodexRuntimeSelection(settings),
      accountId
    )
    const nextActiveId =
      settings.activeCodexManagedAccountId === accountId ? null : nextSelection.host

    this.dependencies.store.updateSettings({
      codexManagedAccounts: nextAccounts,
      activeCodexManagedAccountId: nextActiveId,
      activeCodexManagedAccountIdsByRuntime: nextSelection
    })
    this.dependencies.runtimeHome.syncForCurrentSelection()
    if (account.managedHomeRuntime === 'host' && nextSelection.host === null) {
      this.dependencies.lifecycle.onHostSystemDefaultSelected?.()
    }

    this.dependencies.removeManagedHome(account.managedHomePath, account.id)
    this.dependencies.rateLimits.evictInactiveCodexCache(accountId)
    try {
      await this.dependencies.discardResetAttempts(accountId)
    } catch (error) {
      // Removal already succeeded; retain the ledger's safety guards if cleanup fails.
      console.warn('[codex-accounts] Removed account, but credit ledger cleanup failed:', error)
    }
    this.startQuotaRefresh(
      getSelectedCodexAccountIdForTarget(settings) === accountId ? accountId : undefined
    )
    return this.snapshot()
  }

  async select(
    accountId: string | null,
    target?: CodexAccountSelectionTarget
  ): Promise<CodexRateLimitAccountsState> {
    if (target?.runtime === 'wsl') {
      throw new Error('That Codex account belongs to a different runtime.')
    }
    if (accountId !== null) {
      const account = this.requireAccount(accountId)
      const home = this.dependencies.assertHostOwnership(account.managedHomePath, account.id)
      const credentials = readStoredCodexCredentialState(join(home, 'auth.json'))
      if (credentials === 'missing' || credentials === 'no-credential') {
        throw new Error('Sign in to this Codex account again before selecting it.')
      }
    }

    const previousSettings = this.dependencies.store.getSettings()
    const outgoingAccountId = getSelectedCodexAccountIdForTarget(previousSettings)
    const nextSelection = setSelectedCodexAccountIdForTarget(
      normalizeCodexRuntimeSelection(previousSettings),
      accountId
    )
    this.dependencies.store.updateSettings({
      activeCodexManagedAccountId: accountId,
      activeCodexManagedAccountIdsByRuntime: nextSelection
    })
    try {
      this.dependencies.configMirror.safeSyncToManagedHomes()
      this.dependencies.runtimeHome.syncForCurrentSelection()
      if (accountId === null) {
        this.dependencies.lifecycle.onHostSystemDefaultSelected?.()
      }
    } finally {
      // A failed sync must not leave the outgoing account's quota under the saved selection.
      this.startQuotaRefresh(outgoingAccountId)
    }
    return this.snapshot()
  }

  private normalizeActiveSelection(): void {
    const settings = this.dependencies.store.getSettings()
    const selection = normalizeCodexRuntimeSelection(settings)
    const nextSelection = pruneInvalidCodexRuntimeSelection(
      selection,
      settings.codexManagedAccounts
    )
    if (nextSelection.host === selection.host) {
      return
    }
    this.dependencies.store.updateSettings({
      activeCodexManagedAccountId: nextSelection.host,
      activeCodexManagedAccountIdsByRuntime: nextSelection
    })
    if (selection.host !== null && nextSelection.host === null) {
      this.dependencies.lifecycle.onHostSystemDefaultSelected?.()
    }
  }

  private startQuotaRefresh(outgoingAccountId: string | null | undefined): void {
    void this.dependencies.rateLimits
      .refreshForCodexAccountChange(outgoingAccountId)
      .catch((error) => {
        console.error('[codex-accounts] Quota refresh after account change failed:', error)
      })
  }
}
