import { useCallback, useEffect, useRef, useState } from 'react'
import type { CodexRateLimitAccountsState } from '../../../../shared/managed-account-types'
import type { ProviderRateLimits } from '../../../../shared/rate-limit-types'
import { useAppStore } from '../../store'
import { defaultScopeHost } from '@/lib/default-creation-host'
import { useActiveWorkspaceOwnerTarget } from '@/runtime/use-worktree-runtime-target'
import { runtimeTargetEnvironmentId } from '@/runtime/runtime-client-target'
import {
  fetchProviderAccountsSnapshot,
  selectCodexProviderAccount
} from '@/runtime/runtime-provider-accounts-client'
import {
  markLiveCodexSessionsForRestart,
  resolveCodexRestartPromptAccountLabel
} from '@/lib/codex-session-restart'
import { getCodexAccountSyncKey, getCodexResetProjection } from './codex-switcher-projection'
import {
  buildCodexStatusSwitchTargets,
  getCodexStatusActiveId,
  resolveCodexStatusAccountState
} from './status-bar-codex-accounts'
import { signInCodexAccount } from './codex-sign-in-action'
import { getUsageOwnerHostScope, type OwnerUsageRateLimits } from './use-owner-usage-rate-limits'

export function useCodexSwitcherController(
  codex: ProviderRateLimits,
  ownerUsage?: OwnerUsageRateLimits
) {
  const [open, setOpen] = useState(false)
  const [accountsExpanded, setAccountsExpanded] = useState(false)
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false)
  const [skipFutureResetConfirm, setSkipFutureResetConfirm] = useState(false)
  const [accounts, setAccounts] = useState<CodexRateLimitAccountsState>({
    accounts: [],
    activeAccountId: null
  })
  const [isSwitching, setIsSwitching] = useState(false)
  const [isRedeemingReset, setIsRedeemingReset] = useState(false)
  const [reauthenticatingAccountId, setReauthenticatingAccountId] = useState<string | null>(null)
  const mountedRef = useRef(true)
  const accountsExpandedRef = useRef(accountsExpanded)
  // Why: Radix item-select is separate from the nested button click, so stopPropagation alone won't prevent the row switch.
  const suppressNextAccountSelectRef = useRef(false)
  const suppressNextAccountSelect = useCallback(() => {
    suppressNextAccountSelectRef.current = true
    window.setTimeout(() => {
      suppressNextAccountSelectRef.current = false
    }, 0)
  }, [])
  const openSettingsPage = useAppStore((s) => s.openSettingsPage)
  const openSettingsTarget = useAppStore((s) => s.openSettingsTarget)
  const fetchSettings = useAppStore((s) => s.fetchSettings)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const recordFeatureInteraction = useAppStore((s) => s.recordFeatureInteraction)
  const consumeCodexRateLimitResetCredit = useAppStore((s) => s.consumeCodexRateLimitResetCredit)
  const fetchInactiveCodexAccountUsage = useAppStore((s) => s.fetchInactiveCodexAccountUsage)
  const localInactiveAccounts = useAppStore((s) => s.rateLimits.inactiveCodexAccounts)
  const settings = useAppStore((s) => s.settings)
  // Why: no host picker; the focused workspace's owner, else the default scope host.
  const focusedTarget = useActiveWorkspaceOwnerTarget(defaultScopeHost(settings))
  const runtimeTarget = ownerUsage ? getUsageOwnerHostScope(ownerUsage.remoteOwner) : focusedTarget
  const activeRuntimeEnvironmentId = runtimeTargetEnvironmentId(runtimeTarget)
  const hasActiveRuntimeEnvironment = activeRuntimeEnvironmentId !== null
  const remoteRateLimits = hasActiveRuntimeEnvironment ? ownerUsage?.rateLimits : undefined
  const remoteAccounts = ownerUsage?.remoteCodexAccounts ?? null
  const hasVerifiedRemoteUsage =
    remoteAccounts !== null && !remoteRateLimits?.codex?.usageMetadata?.unverifiableOwner
  const inactiveCodexAccounts = hasActiveRuntimeEnvironment
    ? hasVerifiedRemoteUsage
      ? (remoteRateLimits?.inactiveCodexAccounts ?? [])
      : []
    : localInactiveAccounts
  const codexAccountSyncKey = useAppStore((s) => getCodexAccountSyncKey(s.settings))
  const accountState = resolveCodexStatusAccountState(
    settings,
    hasActiveRuntimeEnvironment ? (remoteAccounts ?? accounts) : accounts,
    activeRuntimeEnvironmentId
  )

  // Why: keyed on owner id, not settings identity, so routine settings mutations don't re-run the remote snapshot fetch.
  const loadAccounts = useCallback(async () => {
    if (activeRuntimeEnvironmentId !== null) {
      return
    }
    const snapshot = await fetchProviderAccountsSnapshot({ kind: 'local' })
    if (!snapshot.failedProviders?.includes('codex') && mountedRef.current) {
      setAccounts(snapshot.codex)
    }
  }, [activeRuntimeEnvironmentId])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    accountsExpandedRef.current = accountsExpanded
  }, [accountsExpanded])

  useEffect(() => {
    // Why: the roster mounts this switcher on demand, while the sync key covers
    // account mutations without refetching again when its submenu opens.
    void loadAccounts().catch((error) => {
      console.error('Failed to load Codex accounts for status bar:', error)
    })
  }, [loadAccounts, codexAccountSyncKey])

  const handleSelectAccount = async (accountId: string | null): Promise<void> => {
    if (isSwitching || reauthenticatingAccountId !== null) {
      return
    }
    const previousActiveAccountId = getCodexStatusActiveId(accountState)
    setIsSwitching(true)
    try {
      const next = await selectCodexProviderAccount(runtimeTarget, {
        accountId,
        runtime: 'host'
      })
      recordFeatureInteraction('codex-account-switching')
      if (mountedRef.current && !hasActiveRuntimeEnvironment) {
        setAccounts(next)
      }
      // Why: remote selections live on the server; local GlobalSettings are untouched, so refetching is pure churn.
      if (!hasActiveRuntimeEnvironment) {
        await fetchSettings()
      }
      const nextActiveAccountId = getCodexStatusActiveId(next)
      if (previousActiveAccountId !== nextActiveAccountId) {
        await markLiveCodexSessionsForRestart({
          previousAccountLabel: resolveCodexRestartPromptAccountLabel(
            accountState.accounts,
            previousActiveAccountId
          ),
          nextAccountLabel: resolveCodexRestartPromptAccountLabel(
            next.accounts,
            nextActiveAccountId
          ),
          // Why: two accounts can share an email, so the labels alone cannot
          // tell the store whether this switch lands back on the launch account.
          previousAccountId: previousActiveAccountId ?? null,
          nextAccountId: nextActiveAccountId ?? null,
          // Why: the mutation wrote this row's slot only, so panes on any other
          // lane still launch under the account they already had.
          owner: runtimeTarget,
          target: { runtime: 'host' }
        })
        // Why: collapse to the summary row (not close) so the follow-up "restart open tabs" prompt appears in the same flow.
        if (mountedRef.current) {
          setAccountsExpanded(false)
        }
      }
    } catch (error) {
      console.error('Failed to switch Codex account from status bar:', error)
    } finally {
      if (mountedRef.current) {
        setIsSwitching(false)
      }
    }
  }

  const handleSignInAccount = (accountId: string): Promise<void> =>
    signInCodexAccount(accountId, {
      accountState,
      accountsExpandedRef,
      fetchInactiveCodexAccountUsage,
      fetchSettings,
      isSwitching,
      mountedRef,
      reauthenticatingAccountId,
      recordFeatureInteraction,
      setAccounts,
      setAccountsExpanded,
      setReauthenticatingAccountId
    })

  const handleRedeemReset = async (): Promise<void> => {
    if (isRedeemingReset) {
      return
    }
    setIsRedeemingReset(true)
    try {
      await consumeCodexRateLimitResetCredit()
    } catch (error) {
      console.error('Failed to redeem Codex rate-limit reset from status bar:', error)
    } finally {
      if (mountedRef.current) {
        setIsRedeemingReset(false)
      }
    }
  }

  const handleResetMenuSelect = (): void => {
    if (settings?.skipCodexRateLimitResetConfirm) {
      void handleRedeemReset()
      return
    }
    setSkipFutureResetConfirm(false)
    setResetConfirmOpen(true)
  }

  const handleConfirmReset = async (): Promise<void> => {
    if (isRedeemingReset) {
      return
    }
    if (skipFutureResetConfirm) {
      try {
        await updateSettings({ skipCodexRateLimitResetConfirm: true })
      } catch (error) {
        console.error('Failed to save Codex reset confirmation preference:', error)
      }
    }
    await handleRedeemReset()
    if (mountedRef.current) {
      setResetConfirmOpen(false)
      setSkipFutureResetConfirm(false)
    }
  }

  const handleOpenChange = useCallback((nextOpen: boolean): void => {
    setOpen(nextOpen)
    if (!nextOpen) {
      setAccountsExpanded(false)
    }
  }, [])

  const handleAccountsExpandedToggle = useCallback((): void => {
    const nextExpanded = !accountsExpanded
    setAccountsExpanded(nextExpanded)
    if (nextExpanded && !hasActiveRuntimeEnvironment) {
      // Why: fetch inactive-account usage only on switcher expansion; remote-owned accounts have no local cache to fill.
      void fetchInactiveCodexAccountUsage()
    }
  }, [accountsExpanded, fetchInactiveCodexAccountUsage, hasActiveRuntimeEnvironment])

  const switchTargets =
    hasActiveRuntimeEnvironment && remoteAccounts === null
      ? []
      : buildCodexStatusSwitchTargets(accountState)
  const activeTarget = switchTargets.find((target) => target.active)
  const displayedUsage = hasActiveRuntimeEnvironment
    ? hasVerifiedRemoteUsage
      ? remoteRateLimits?.codex
      : null
    : codex
  const activeUsage =
    !isSwitching &&
    switchTargets.length > 0 &&
    (displayedUsage?.status === 'fetching' ||
      displayedUsage?.session ||
      displayedUsage?.weekly ||
      displayedUsage?.monthly)
      ? displayedUsage
      : null
  const resetProjection = getCodexResetProjection(codex, hasActiveRuntimeEnvironment)

  return {
    accountsExpanded,
    activeTarget,
    activeUsage,
    accountOwner: runtimeTarget,
    handleAccountsExpandedToggle,
    handleConfirmReset,
    handleOpenChange,
    handleResetMenuSelect,
    handleSelectAccount,
    handleSignInAccount,
    hasActiveRuntimeEnvironment,
    inactiveCodexAccounts,
    isRedeemingReset,
    isSwitching,
    open,
    openSettingsPage,
    openSettingsTarget,
    reauthenticatingAccountId,
    resetConfirmOpen,
    ...resetProjection,
    setResetConfirmOpen,
    setSkipFutureResetConfirm,
    skipFutureResetConfirm,
    suppressNextAccountSelect,
    suppressNextAccountSelectRef,
    switchTargets
  }
}
