import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { PHONE_PROVIDER_ACCOUNT_SWITCH_RUNTIME_CAPABILITY } from '../../../src/shared/account-runtime-capabilities'
import { readAccountsSnapshot, saveAccountsSnapshot } from './account-snapshot-cache'
import { View, Text, Pressable, ScrollView, ActivityIndicator } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { useFocusEffect, useLocalSearchParams } from 'expo-router'
import { ChevronLeft, Check, RefreshCw, User } from 'lucide-react-native'
import { loadHosts } from '../transport/host-store'
import { useHostClient } from '../transport/host-client-hooks'
import { colors, spacing } from '../theme/mobile-theme'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { styles } from './mobile-accounts-screen-styles'
import { useNow } from '../hooks/use-now'
import { ClaudeIcon, OpenAIIcon } from '../components/AgentIcons'
import {
  type AccountsSnapshot,
  type ProviderKey,
  decodeAccountsSnapshot,
  getActiveProviderRateLimits,
  getInactiveProviderUsage,
  getUsageBarState,
  getWindowResetLabel,
  hasActiveProviderUsage,
  UsageBar
} from '../components/AccountUsage'
import {
  getActiveCodexAccountIdForRateLimitTarget,
  getCodexResetCreditSummary
} from '../components/codex-reset-credit'
import { CodexResetCreditAction } from '../components/CodexResetCreditAction'
import { useCodexResetCreditAction } from '../components/use-codex-reset-credit-action'
import { ConfirmModal } from '../components/ConfirmModal'
import { useRouteHandoff } from '../navigation/route-handoff'
import { startRuntimeCapabilityProbe } from '../transport/runtime-capability-probe'
import { MobileProviderAccountSection } from './MobileProviderAccountSection'
import { AccountEmail } from './AccountEmail'
import { MobileGrokUsageSection } from './MobileGrokUsageSection'
import {
  type AntigravityAccountState,
  listAntigravityAccounts,
  selectAntigravityAccount,
  selectManagedDataAccount
} from './provider-account-operations'

type AccountsNotice = { title: string; message: string }

const managedProviders = [
  { id: 'opencode', title: 'OpenCode' },
  { id: 'devin', title: 'Devin' }
] as const

/**
 * The host's agent accounts. Drawn by the page, so prompts are `ConfirmModal`s rather than
 * `Alert.alert` (a no-op on React Native Web) and Back is the handoff's, which pops the shell.
 */
export function MobileAccountsScreen() {
  useMobileColorScheme()
  const router = useRouteHandoff()
  const insets = useSafeAreaInsets()
  const { hostId } = useLocalSearchParams<{ hostId: string }>()

  // Why: shared client per host. See docs/mobile-shared-client-per-host.md.
  const { client, state: connState } = useHostClient(hostId)
  const [hostName, setHostName] = useState<string>('')
  const [stored, setStored] = useState<{
    hostId: string
    snapshot: AccountsSnapshot
    at: number
  } | null>(null)
  const [accepted, setAccepted] = useState<{
    hostId: string
    client: typeof client
    connectedAt: number | null
    generation: number | undefined
    snapshot: AccountsSnapshot
  } | null>(null)
  const connectedAt = client?.getLastConnectedAt?.() ?? null
  const generation = client?.getGeneration?.()
  const scope = useRef({ hostId, client, connectedAt, generation, connState })
  useLayoutEffect(() => {
    scope.current = { hostId, client, connectedAt, generation, connState }
  })
  const liveSnapshot =
    connState === 'connected' &&
    accepted &&
    accepted.hostId === hostId &&
    accepted.client === client &&
    accepted.connectedAt === connectedAt &&
    accepted.generation === generation
      ? accepted.snapshot
      : null
  const live = liveSnapshot !== null
  const snapshot =
    connState === 'auth-failed'
      ? null
      : (liveSnapshot ?? (stored?.hostId === hostId ? stored.snapshot : null))
  useEffect(() => {
    if (!hostId || connState === 'auth-failed') {
      return
    }
    let stale = false
    void readAccountsSnapshot(hostId).then((result) => {
      if (!stale && result) {
        setStored((current) =>
          current?.hostId === hostId && current.at >= result.at
            ? current
            : { hostId, snapshot: result.data, at: result.at }
        )
      }
    })
    return () => {
      stale = true
    }
  }, [hostId, connState])
  const [error, setError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [busyAccountId, setBusyAccountId] = useState<string | null>(null)
  const [clockEnabled, setClockEnabled] = useState(false)
  const [notice, setNotice] = useState<AccountsNotice | null>(null)
  const connected = connState === 'connected'
  const [switchCapableClient, setSwitchCapableClient] = useState<typeof client>(null)
  const [antigravity, setAntigravity] = useState<AntigravityAccountState | null>(null)
  const canSwitchProviders = connected && client !== null && switchCapableClient === client

  useEffect(() => {
    setSwitchCapableClient(null)
    if (!client || !connected) {
      return
    }
    return startRuntimeCapabilityProbe(client, (capabilities) => {
      setSwitchCapableClient(
        capabilities.includes(PHONE_PROVIDER_ACCOUNT_SWITCH_RUNTIME_CAPABILITY) ? client : null
      )
    })
  }, [client, connected])

  useEffect(() => {
    setAntigravity(null)
    if (!client || !canSwitchProviders) {
      return
    }
    let cancelled = false
    void listAntigravityAccounts(client).then(
      (state) => {
        if (!cancelled) {
          setAntigravity(state)
        }
      },
      () => {}
    )
    return () => {
      cancelled = true
    }
  }, [client, canSwitchProviders])

  useEffect(() => {
    setRefreshing(false)
  }, [hostId, client, connState, connectedAt, generation])

  const stillCurrent = useCallback(() => {
    const current = scope.current
    return (
      current.hostId === hostId &&
      current.client === client &&
      current.connectedAt === connectedAt &&
      current.generation === generation &&
      current.connState === 'connected' &&
      client?.getGeneration?.() === generation &&
      (client?.getLastConnectedAt?.() ?? null) === connectedAt
    )
  }, [client, connectedAt, generation, hostId])
  const acceptSnapshot = useCallback(
    (nextSnapshot: AccountsSnapshot) => {
      if (!stillCurrent()) {
        return
      }
      setAccepted({ hostId, client, connectedAt, generation, snapshot: nextSnapshot })
      setStored({ hostId, snapshot: nextSnapshot, at: Date.now() })
      saveAccountsSnapshot(hostId, nextSnapshot)
      setError(null)
    },
    [client, connectedAt, generation, hostId, stillCurrent]
  )
  const rejectInvalidSnapshot = useCallback(() => {
    if (stillCurrent()) {
      setAccepted(null)
      setError('Invalid accounts snapshot from host')
    }
  }, [stillCurrent])
  const {
    supported: codexResetSupported,
    resetting: resettingCodex,
    resetScope,
    scopeLabel: resetScopeLabel,
    confirmReset: confirmCodexReset,
    confirmation: codexResetConfirmation,
    acceptReset: acceptCodexReset,
    cancelReset: cancelCodexReset
  } = useCodexResetCreditAction({
    client,
    connected: live,
    snapshot: live ? snapshot : null,
    accountMutationBusy: busyAccountId !== null,
    onSnapshot: acceptSnapshot,
    onNotice: setNotice
  })

  useFocusEffect(
    useCallback(() => {
      setClockEnabled(true)
      return () => setClockEnabled(false)
    }, [])
  )
  // Why: snapshot pushes only arrive when the desktop's rate-limit poll completes.
  const now = useNow(60_000, clockEnabled)

  useEffect(() => {
    if (!hostId) {
      return
    }
    let stale = false
    void loadHosts().then((hosts) => {
      if (stale) {
        return
      }
      const host = hosts.find((h) => h.id === hostId)
      if (!host) {
        setError('Host not found')
        return
      }
      setHostName(host.name)
    })
    return () => {
      stale = true
    }
  }, [hostId])

  // Why: subscribe to streaming snapshot updates so usage bars refresh in
  // place when the desktop's rate-limit poll completes (every 5 min) or
  // when the user switches accounts. Falls back to a one-shot accounts.list
  // if the subscription stream errors.
  useEffect(() => {
    if (!client || connState !== 'connected') {
      return
    }
    const unsubscribe = client.subscribe('accounts.subscribe', null, (payload) => {
      if (!payload || typeof payload !== 'object') {
        return
      }
      const evt = payload as { type?: string; snapshot?: unknown }
      if (evt.type === 'ready' || evt.type === 'snapshot') {
        try {
          acceptSnapshot(decodeAccountsSnapshot(evt.snapshot))
        } catch {
          rejectInvalidSnapshot()
        }
      }
    })
    return unsubscribe
  }, [acceptSnapshot, client, connState, rejectInvalidSnapshot])

  const refresh = useCallback(async () => {
    if (!client || !stillCurrent()) {
      return
    }
    setRefreshing(true)
    try {
      const res = await client.sendRequest('accounts.list')
      if (!stillCurrent()) {
        return
      }
      if (res.ok) {
        acceptSnapshot(decodeAccountsSnapshot(res.result))
      } else {
        setError(res.error.message)
      }
    } catch (e) {
      if (!stillCurrent()) {
        return
      }
      if (e instanceof Error && e.message === 'Invalid accounts snapshot from host') {
        rejectInvalidSnapshot()
      } else {
        setError(e instanceof Error ? e.message : String(e))
      }
    } finally {
      if (stillCurrent()) {
        setRefreshing(false)
      }
    }
  }, [acceptSnapshot, client, rejectInvalidSnapshot, stillCurrent])

  const selectAccount = useCallback(
    async (provider: ProviderKey, accountId: string | null) => {
      if (!client || !live || !stillCurrent()) {
        return
      }
      const codexTarget = provider === 'codex' ? snapshot?.rateLimits.codexTarget : null
      if (provider === 'codex' && !codexTarget) {
        return
      }
      setBusyAccountId(accountId ?? `${provider}:default`)
      const method =
        provider === 'claude'
          ? 'accounts.selectClaude'
          : codexTarget?.runtime === 'wsl'
            ? 'accounts.selectCodexForTarget'
            : 'accounts.selectCodex'
      try {
        // Why: old hosts silently strip unknown target fields. Use the distinct
        // targeted RPC for WSL so version skew fails before mutating host state.
        const params =
          codexTarget?.runtime === 'wsl' ? { accountId, target: codexTarget } : { accountId }
        const res = await client.sendRequest(method, params)
        if (!res.ok) {
          setNotice({ title: 'Could not switch account', message: res.error.message })
        } else {
          // Why: optimistic refresh — the streaming subscription will also
          // emit, but a one-shot keeps the UI responsive even if the stream
          // is temporarily disconnected.
          await refresh()
        }
      } catch (e) {
        setNotice({
          title: 'Could not switch account',
          message: e instanceof Error ? e.message : String(e)
        })
      } finally {
        setBusyAccountId(null)
      }
    },
    [client, live, refresh, snapshot, stillCurrent]
  )

  const selectProviderAccount = async (
    provider: (typeof managedProviders)[number]['id'] | 'antigravity',
    title: string,
    accountId: string | null
  ) => {
    if (!client || !canSwitchProviders || busyAccountId !== null || resettingCodex) {
      return
    }
    setBusyAccountId(`${title}:${accountId ?? 'default'}`)
    try {
      if (provider === 'antigravity') {
        if (accountId !== null) {
          setAntigravity(await selectAntigravityAccount(client, accountId))
        }
      } else {
        await selectManagedDataAccount(client, provider, accountId)
        await refresh()
      }
    } catch (error) {
      setNotice({
        title: 'Could not switch account',
        message: error instanceof Error ? error.message : String(error)
      })
    } finally {
      setBusyAccountId(null)
    }
  }

  const providerSwitchDisabled = busyAccountId !== null || resettingCodex || !canSwitchProviders

  const renderProviderSection = (provider: ProviderKey, title: string) => {
    if (!snapshot) {
      return null
    }
    const state = provider === 'claude' ? snapshot.claude : snapshot.codex
    const activeAccountId =
      provider === 'codex' && snapshot.codex.activeAccountIdsByRuntime
        ? getActiveCodexAccountIdForRateLimitTarget(snapshot)
        : state.activeAccountId
    const activeUsage = live ? getActiveProviderRateLimits(snapshot, provider) : null
    const activeSessionBar = getUsageBarState(activeUsage, 'session')
    const activeWeeklyBar = getUsageBarState(activeUsage, 'weekly')
    const resetCredit = provider === 'codex' ? getCodexResetCreditSummary(activeUsage, now) : null
    const Icon = provider === 'claude' ? ClaudeIcon : OpenAIIcon
    return (
      <View style={styles.section}>
        <View style={styles.sectionHeader}>
          <Icon size={14} />
          <Text style={styles.sectionHeading}>{title}</Text>
        </View>
        <View style={styles.card}>
          {/* System default row */}
          <Pressable
            style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
            onPress={() => selectAccount(provider, null)}
            disabled={busyAccountId !== null || resettingCodex || !live}
          >
            <View style={styles.rowMain}>
              <Text style={styles.rowTitle}>System default</Text>
              <Text style={styles.rowSubtitle}>Use the agent&apos;s own login</Text>
              {/* Why: when system default is the active selection, activeUsage
                  holds the system-default login's rate limits — surface them
                  here so non-managed users still see their usage. */}
              {activeAccountId === null && hasActiveProviderUsage(activeUsage) ? (
                <View style={styles.usageRow}>
                  <UsageBar
                    label="5h"
                    usedPercent={activeSessionBar.usedPercent}
                    unavailable={activeSessionBar.unavailable}
                    loading={activeSessionBar.loading}
                    resetText={getWindowResetLabel(activeUsage, 'session', now)}
                  />
                  <UsageBar
                    label="7d"
                    usedPercent={activeWeeklyBar.usedPercent}
                    unavailable={activeWeeklyBar.unavailable}
                    loading={activeWeeklyBar.loading}
                    resetText={getWindowResetLabel(activeUsage, 'weekly', now)}
                  />
                </View>
              ) : null}
            </View>
            <View style={styles.rowTrailing}>
              {activeAccountId === null ? (
                <Check size={16} color={colors.accent} />
              ) : busyAccountId === `${provider}:default` ? (
                <ActivityIndicator size="small" color={colors.textSecondary} />
              ) : null}
            </View>
          </Pressable>

          {state.accounts.map((account) => {
            const isActive = activeAccountId === account.id
            const inactiveEntry =
              live && !isActive ? getInactiveProviderUsage(snapshot, provider, account.id) : null
            const usage = isActive ? activeUsage : (inactiveEntry?.rateLimits ?? null)
            const isFetching =
              (isActive && usage?.status === 'fetching') ||
              (!isActive && inactiveEntry?.isFetching === true)
            const sessionBar = getUsageBarState(usage, 'session', isFetching)
            const weeklyBar = getUsageBarState(usage, 'weekly', isFetching)
            return (
              <View key={account.id}>
                <View style={styles.separator} />
                <Pressable
                  style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
                  onPress={() => selectAccount(provider, account.id)}
                  disabled={busyAccountId !== null || resettingCodex || !live || isActive}
                >
                  <View style={styles.rowMain}>
                    {account.displayName != null ? (
                      <Text style={styles.rowTitle} numberOfLines={1}>
                        {account.displayName}
                      </Text>
                    ) : (
                      <AccountEmail text={account.email} style={styles.rowTitle} />
                    )}
                    <View style={styles.usageRow}>
                      <UsageBar
                        label="5h"
                        usedPercent={sessionBar.usedPercent}
                        unavailable={sessionBar.unavailable}
                        loading={sessionBar.loading}
                        resetText={getWindowResetLabel(usage, 'session', now)}
                      />
                      <UsageBar
                        label="7d"
                        usedPercent={weeklyBar.usedPercent}
                        unavailable={weeklyBar.unavailable}
                        loading={weeklyBar.loading}
                        resetText={getWindowResetLabel(usage, 'weekly', now)}
                      />
                    </View>
                    {usage?.error ? (
                      <Text style={styles.errorText} numberOfLines={1}>
                        {usage.error}
                      </Text>
                    ) : null}
                  </View>
                  <View style={styles.rowTrailing}>
                    {isActive ? (
                      <Check size={16} color={colors.accent} />
                    ) : busyAccountId === account.id ? (
                      <ActivityIndicator size="small" color={colors.textSecondary} />
                    ) : null}
                  </View>
                </Pressable>
              </View>
            )
          })}
          {resetCredit && codexResetSupported && resetScope && connState === 'connected' ? (
            <CodexResetCreditAction
              summary={resetCredit}
              scopeLabel={resetScopeLabel}
              busy={resettingCodex}
              disabled={resettingCodex || busyAccountId !== null || connState !== 'connected'}
              onPress={confirmCodexReset}
            />
          ) : null}
        </View>
      </View>
    )
  }

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <View style={styles.topRow}>
        <Pressable
          style={styles.backButton}
          onPress={() => router.back()}
          accessibilityRole="button"
          accessibilityLabel="Back"
        >
          <ChevronLeft size={22} color={colors.textPrimary} />
        </Pressable>
        <View style={styles.titleWrap}>
          <Text style={styles.heading}>Accounts</Text>
          {hostName ? (
            <Text style={styles.subheading} numberOfLines={1}>
              {hostName}
            </Text>
          ) : null}
        </View>
        <Pressable
          style={styles.iconButton}
          onPress={refresh}
          disabled={!client || refreshing || connState !== 'connected'}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Refresh accounts"
        >
          {refreshing ? (
            <ActivityIndicator size="small" color={colors.textSecondary} />
          ) : (
            <RefreshCw size={18} color={colors.textSecondary} />
          )}
        </Pressable>
      </View>

      <ScrollView
        contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + spacing.xl }]}
      >
        {connState !== 'connected' && !snapshot ? (
          <View style={styles.placeholder}>
            <ActivityIndicator color={colors.textSecondary} />
            <Text style={styles.placeholderText}>Connecting to {hostName || 'host'}…</Text>
          </View>
        ) : error && !snapshot ? (
          <View style={styles.placeholder}>
            <Text style={styles.errorText}>{error}</Text>
          </View>
        ) : !snapshot ? (
          <View style={styles.placeholder}>
            <ActivityIndicator color={colors.textSecondary} />
            <Text style={styles.placeholderText}>Loading accounts…</Text>
          </View>
        ) : (
          <>
            {!live ? (
              <Text style={styles.placeholderText}>
                {stored?.hostId === hostId
                  ? `Last saved ${new Date(stored.at).toLocaleString()}`
                  : 'Last saved accounts'}
              </Text>
            ) : null}
            {renderProviderSection('claude', 'Claude')}
            {renderProviderSection('codex', 'Codex')}
            {canSwitchProviders
              ? managedProviders.map(({ id, title }) => {
                  const state = snapshot[id]
                  return state && state.accounts.length > 0 ? (
                    <MobileProviderAccountSection
                      key={id}
                      title={title}
                      accounts={[{ id: null, label: 'System default' }, ...state.accounts]}
                      activeAccountId={state.activeAccountId}
                      busyAccountKey={busyAccountId}
                      disabled={providerSwitchDisabled}
                      onSelect={(accountId) => void selectProviderAccount(id, title, accountId)}
                    />
                  ) : null
                })
              : null}
            {canSwitchProviders && antigravity ? (
              <MobileProviderAccountSection
                title="Antigravity"
                accounts={antigravity.accounts.map(({ id, email }) => ({
                  id,
                  label: email ?? 'Saved account'
                }))}
                activeAccountId={antigravity.selectedAccountId ?? antigravity.activeAccountId}
                busyAccountKey={busyAccountId}
                disabled={providerSwitchDisabled}
                onSelect={(accountId) =>
                  void selectProviderAccount('antigravity', 'Antigravity', accountId)
                }
              />
            ) : null}
            {snapshot.rateLimits.grok ? (
              <MobileGrokUsageSection limits={snapshot.rateLimits.grok} now={now} />
            ) : null}
            <View style={styles.footerHint}>
              <User size={14} color={colors.textMuted} />
              <Text style={styles.footerHintText}>
                Add or re-authenticate accounts from desktop Settings → Accounts.
              </Text>
            </View>
          </>
        )}
      </ScrollView>
      <ConfirmModal
        visible={codexResetConfirmation !== null}
        title={codexResetConfirmation?.title ?? ''}
        message={codexResetConfirmation?.message}
        confirmLabel="Use reset"
        onConfirm={acceptCodexReset}
        onCancel={cancelCodexReset}
      />
      <ConfirmModal
        visible={notice !== null}
        title={notice?.title ?? ''}
        message={notice?.message}
        confirmLabel="OK"
        cancelLabel={null}
        onCancel={() => setNotice(null)}
      />
    </SafeAreaView>
  )
}
