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
import { retainDetachedCodexHistory } from './codex-detached-history'
import type { CodexAccountServiceLifecycle } from './codex-account-service-types'
import { toCodexManagedAccountSummary } from './codex-account-service-types'
import { readStoredCodexCredentialState } from './managed-codex-auth-readiness'
import { assertCodexFileCredentialStore } from './managed-codex-credential-store'
import {
  getCodexSelectionTargetForAccount,
  getSelectedCodexAccountIdForTarget,
  normalizeCodexAccountSelectionTarget,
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
    if (account.managedHomeRuntime === 'wsl') {
      throw new Error('Detach this Codex account on the host that owns its home.')
    }
    const assertOwnedHome = (): string =>
      this.dependencies.assertHostOwnership(account.managedHomePath, accountId)
    assertOwnedHome()
    const settings = this.dependencies.store.getSettings()
    const nextAccounts = settings.codexManagedAccounts.filter((entry) => entry.id !== accountId)
    const nextSelection = removeCodexAccountIdFromSelection(
      normalizeCodexRuntimeSelection(settings),
      accountId
    )
    const nextActiveId =
      settings.activeCodexManagedAccountId === accountId ? null : nextSelection.host

    // Keep the provider store in place: an open writer may outlive any Quirky pane.
    await this.dependencies.store.updateSettingsAndFlush({
      codexManagedAccounts: nextAccounts,
      activeCodexManagedAccountId: nextActiveId,
      activeCodexManagedAccountIdsByRuntime: nextSelection,
      codexDetachedHomes: [
        ...(settings.codexDetachedHomes ?? []),
        {
          id: accountId,
          managedHomePath: account.managedHomePath,
          providerAccountId: account.providerAccountId,
          workspaceAccountId: account.workspaceAccountId
        }
      ]
    })
    await retainDetachedCodexHistory(accountId, assertOwnedHome)
    try {
      this.dependencies.runtimeHome.syncForCurrentSelection()
      if (settings.activeCodexManagedAccountId === accountId && nextSelection.host === null) {
        this.dependencies.lifecycle.onHostSystemDefaultSelected?.()
      }
    } catch (error) {
      console.warn('[codex-accounts] Detached account, but selection sync failed:', error)
    }
    this.dependencies.rateLimits.evictInactiveCodexCache(accountId)
    try {
      await this.dependencies.discardResetAttempts(accountId)
    } catch (error) {
      // Removal already succeeded; retain the ledger's safety guards if cleanup fails.
      console.warn('[codex-accounts] Removed account, but credit ledger cleanup failed:', error)
    }
    const accountTarget = getCodexSelectionTargetForAccount(account)
    this.startQuotaRefresh(
      getSelectedCodexAccountIdForTarget(settings, accountTarget) === accountId
        ? accountId
        : undefined,
      accountTarget
    )
    return this.snapshot()
  }

  async select(
    accountId: string | null,
    target?: CodexAccountSelectionTarget
  ): Promise<CodexRateLimitAccountsState> {
    let effectiveTarget = target
    if (accountId !== null) {
      const account = this.requireAccount(accountId)
      const accountTarget = getCodexSelectionTargetForAccount(account)
      const requestedTarget = normalizeCodexAccountSelectionTarget(target ?? accountTarget)
      const normalizedAccountTarget = normalizeCodexAccountSelectionTarget(accountTarget)
      if (
        requestedTarget.runtime !== normalizedAccountTarget.runtime ||
        (requestedTarget.wslDistro !== null &&
          requestedTarget.wslDistro !== normalizedAccountTarget.wslDistro)
      ) {
        throw new Error('That Codex account belongs to a different runtime.')
      }
      if (normalizedAccountTarget.runtime === 'host') {
        const home = this.dependencies.assertHostOwnership(account.managedHomePath, account.id)
        assertCodexFileCredentialStore(home)
        const credentials = readStoredCodexCredentialState(join(home, 'auth.json'))
        if (credentials === 'missing' || credentials === 'no-credential') {
          throw new Error('Sign in to this Codex account again before selecting it.')
        }
      }
      effectiveTarget = accountTarget
    }

    const previousSettings = this.dependencies.store.getSettings()
    const outgoingAccountId = getSelectedCodexAccountIdForTarget(previousSettings, effectiveTarget)
    const nextSelection = setSelectedCodexAccountIdForTarget(
      normalizeCodexRuntimeSelection(previousSettings),
      accountId,
      effectiveTarget
    )
    this.dependencies.store.updateSettings({
      activeCodexManagedAccountId:
        effectiveTarget?.runtime === 'wsl' ? nextSelection.host : accountId,
      activeCodexManagedAccountIdsByRuntime: nextSelection
    })
    try {
      this.dependencies.configMirror.safeSyncToManagedHomes()
      this.dependencies.runtimeHome.syncForCurrentSelection(effectiveTarget)
      if (
        accountId === null &&
        normalizeCodexAccountSelectionTarget(effectiveTarget).runtime === 'host'
      ) {
        this.dependencies.lifecycle.onHostSystemDefaultSelected?.()
      }
    } finally {
      // A failed sync must not leave the outgoing account's quota under the saved selection.
      this.startQuotaRefresh(outgoingAccountId, effectiveTarget)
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
    const changed =
      nextSelection.host !== selection.host ||
      JSON.stringify(nextSelection.wsl) !== JSON.stringify(selection.wsl)
    if (!changed) {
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

  private startQuotaRefresh(
    outgoingAccountId: string | null | undefined,
    target: CodexAccountSelectionTarget | undefined
  ): void {
    void this.dependencies.rateLimits
      .refreshForCodexAccountChange(outgoingAccountId, target)
      .catch((error) => {
        console.error('[codex-accounts] Quota refresh after account change failed:', error)
      })
  }
}
