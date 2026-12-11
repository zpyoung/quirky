import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Alert, Linking, View } from 'react-native'
import { useFocusEffect } from 'expo-router'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { useOpenMobileAccounts } from '../accounts/use-open-mobile-accounts'
import { useAvatarCapabilityProbe, useAvatarHostId } from '../avatar/avatar-host-store'
import { useBotsHostId } from '../bots/bot-hosts'
import { getProvenCachedWorktrees } from '../cache/worktree-cache'
import { ActionSheetModal } from '../components/ActionSheetModal'
import { MobileHomeQuickActions } from '../components/MobileHomeQuickActions'
import { ConfirmModal } from '../components/ConfirmModal'
import { getHostListActionSheetActions } from '../host-list-action-sheet-actions'
import { hostNewWorktreeRoute } from '../host-route-action-state'
import { hostRouteWithNotice } from '../host-route-notice'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useResponsiveLayout } from '../layout/responsive-layout'
import { useNeedsYouCapabilityProbe, useNeedsYouHostId } from '../needs-you/needs-you-capable-hosts'
import { RootTabBar } from '../navigation/RootTabBar'
import { triggerMediumImpact } from '../platform/haptics'
import { useOpenMobileSession } from '../session/use-open-mobile-session'
import { useOpenMobileTasks } from '../tasks/use-open-mobile-tasks'
import { MobileSegmentedControl } from '../components/MobileSegmentedControl'
import { SettingsMenuContent } from '../settings/settings-menu-screen'
import { PendingCredentialCleanupCard } from '../settings/pending-credential-cleanup-card'
import { SettingsAppUpdateSection } from '../settings/settings-app-update-section'
import { colors, spacing } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import {
  useDisconnectHostClient,
  useForceReconnect,
  useForgetHostClient
} from '../transport/host-client-hooks'
import { hostEndpointLabel } from '../transport/host-endpoint-label'
import { resolveHomeHostConnectionState } from '../transport/home-host-auto-connect'
import { removeHostAndCloseClient } from '../transport/host-removal-lifecycle'
import { loadHostCatalog } from '../transport/host-store'
import type { HostCatalogEntry, HostProfile } from '../transport/types'
import { useOpenMobileHostEdit } from '../transport/use-open-mobile-host-edit'
import type { HomeWorktreeSummary } from '../worktree/home-worktree-info'
import { isResumeTargetConfirmedMissing, type HomeResumeCard } from '../worktree/home-resume-card'
import { MobileHomeAutomations } from './MobileHomeAutomations'
import { MobileHomeSection } from './MobileHomeSection'
import { MobileHomeUsage } from './MobileHomeUsage'
import { MobileHomeEmptyState } from './MobileHomeEmptyState'
import { MobileHomeHostList } from './MobileHomeHostList'
import { MobileHomeListFooter } from './MobileHomeListFooter'
import { MobileHomeTopBar } from './MobileHomeTopBar'
import { useMobileHomeData } from './use-mobile-home-data'

const HOME_TABS = [
  { value: 'feed', key: 'home.tabs.feed', label: 'Feed' },
  { value: 'usage', key: 'home.tabs.usage', label: 'Usage' },
  { value: 'automations', key: 'home.tabs.automations', label: 'Automations' },
  { value: 'settings', key: 'common.settings', label: 'Settings' }
] as const

type HomeTab = (typeof HOME_TABS)[number]['value']

// Avatar is the default tab once per launch, and only while home is the first screen you see.
let avatarDefaultSettled = false

function useAvatarDefaultTab(avatarHostId: string | null, openAvatar: () => void): void {
  const focusedRef = useRef(false)
  useFocusEffect(
    useCallback(() => {
      focusedRef.current = true
      return () => {
        focusedRef.current = false
        avatarDefaultSettled = true
      }
    }, [])
  )
  useEffect(() => {
    if (avatarHostId !== null && focusedRef.current && !avatarDefaultSettled) {
      avatarDefaultSettled = true
      openAvatar()
    }
  }, [avatarHostId, openAvatar])
}

export function MobileHomeScreen() {
  useMobileColorScheme()
  const data = useMobileHomeData()
  const insets = useSafeAreaInsets()
  const pairedHostIds = useMemo(() => data.hostCatalog.map((host) => host.id), [data.hostCatalog])
  useAvatarCapabilityProbe(data.allClients)
  useNeedsYouCapabilityProbe(data.allClients)
  const avatarHostId = useAvatarHostId(pairedHostIds)
  const needsYouHostId = useNeedsYouHostId(pairedHostIds)
  const botsHostId = useBotsHostId(pairedHostIds)
  const { router } = data
  const openAvatar = useCallback(() => router.replace('/avatar'), [router])
  useAvatarDefaultTab(avatarHostId, openAvatar)
  const bottomInset =
    avatarHostId === null && needsYouHostId === null && botsHostId === null ? insets.bottom : 0
  const { isWideLayout, contentMaxWidth } = useResponsiveLayout()
  const openMobileHostEdit = useOpenMobileHostEdit()
  const openMobileTasks = useOpenMobileTasks()
  const openMobileSession = useOpenMobileSession()
  const openMobileAccounts = useOpenMobileAccounts()
  const disconnectHostClient = useDisconnectHostClient()
  const forgetHostClient = useForgetHostClient()
  const forceReconnectHost = useForceReconnect()
  const [tab, setTab] = useState<HomeTab>('feed')
  const [actionTarget, setActionTarget] = useState<HostProfile | null>(null)
  const [confirmRemove, setConfirmRemove] = useState<{ id: string; name: string } | null>(null)

  const openResume = useCallback(
    (card: HomeResumeCard) => {
      if (
        isResumeTargetConfirmedMissing(
          card,
          getProvenCachedWorktrees(card.hostId) as HomeWorktreeSummary[] | null
        )
      ) {
        data.router.push(hostRouteWithNotice(card.hostId, 'worktree-missing'))
        return
      }
      openMobileSession({
        hostId: card.hostId,
        worktreeId: card.worktree.worktreeId,
        name: card.worktree.displayName || card.worktree.repo
      })
    },
    [data.router, openMobileSession]
  )

  function openHost(host: HostCatalogEntry): void {
    if (host.credentialStatus === 'missing') {
      data.router.push('/pair-scan')
    } else if (host.credentialStatus === 'temporarily-unavailable') {
      void loadHostCatalog()
        .then(data.setHostCatalog)
        .catch(() => Alert.alert('Could not check pairing', 'Please try again.'))
    } else {
      data.router.push(`/h/${host.id}`)
    }
  }

  function openHostActions(host: HostCatalogEntry): void {
    if (host.profile) {
      setActionTarget(host.profile)
    } else {
      setConfirmRemove(host)
    }
  }

  async function handleRemove(): Promise<void> {
    if (!confirmRemove) {
      return
    }
    const host = confirmRemove
    try {
      await removeHostAndCloseClient(host.id, forgetHostClient)
      setConfirmRemove(null)
      data.setHostCatalog(await loadHostCatalog())
    } catch {
      setConfirmRemove(host)
      Alert.alert('Could not remove host', 'Please try again.')
    }
  }

  const t = useMobileTranslation()
  const tabs = useMemo(
    () => HOME_TABS.map(({ value, key, label }) => ({ value, label: t(key, label) })),
    [t]
  )
  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <MobileHomeTopBar />
      <View style={[styles.tabs, { maxWidth: contentMaxWidth }]}>
        <MobileSegmentedControl segments={tabs} selected={tab} onSelect={setTab} fill />
      </View>
      {tab === 'feed' ? (
        data.hostCatalog.length === 0 ? (
          <MobileHomeEmptyState
            bottomInset={bottomInset}
            contentMaxWidth={contentMaxWidth}
            isWideLayout={isWideLayout}
            onPairDesktop={() => data.router.push('/pair-scan')}
          />
        ) : (
          <>
            <MobileHomeHostList
              autoConnectHostIds={data.autoConnectHostIds}
              contentMaxWidth={contentMaxWidth}
              footer={
                <MobileHomeListFooter
                  connectedHosts={data.connectedHosts}
                  resumeCard={data.resumeCard}
                  taskProvidersByHost={data.taskProvidersByHost}
                  onOpenResume={openResume}
                  onOpenTasks={openMobileTasks}
                />
              }
              hostAttempts={data.hostAttempts}
              hostLastConnected={data.hostLastConnected}
              hostConnections={data.hostConnections}
              hosts={data.sortedHostCatalog}
              hostStates={data.hostStates}
              isWideLayout={isWideLayout}
              worktreeInfo={data.worktreeInfo}
              onOpen={openHost}
              onLongPress={(host) => {
                triggerMediumImpact()
                openHostActions(host)
              }}
              onOpenActions={openHostActions}
            />
            <View
              style={[
                styles.feedActions,
                { maxWidth: contentMaxWidth, paddingBottom: bottomInset + spacing.sm }
              ]}
            >
              <MobileHomeQuickActions
                connectedHosts={data.connectedHosts}
                onCreateWorkspace={(hostId) => data.router.push(hostNewWorktreeRoute(hostId))}
                onPairDesktop={() => data.router.push('/pair-scan')}
              />
            </View>
          </>
        )
      ) : (
        <MobileHomeSection bottomInset={bottomInset} contentMaxWidth={contentMaxWidth}>
          {tab === 'usage' ? (
            <MobileHomeUsage
              accountsHosts={data.accountsHosts}
              stats={data.stats}
              statsLastKnown={data.statsLastKnown}
              onOpenAccounts={openMobileAccounts}
            />
          ) : tab === 'automations' ? (
            <MobileHomeAutomations hosts={data.connectedHosts} clients={data.allClients} />
          ) : (
            <SettingsMenuContent
              push={(route) => data.router.push(route)}
              openExternal={(url) => Linking.openURL(url)}
            >
              <SettingsAppUpdateSection />
              <PendingCredentialCleanupCard />
            </SettingsMenuContent>
          )}
        </MobileHomeSection>
      )}
      <ActionSheetModal
        visible={actionTarget != null}
        title={actionTarget?.name}
        message={actionTarget ? hostEndpointLabel(actionTarget.endpoint) : undefined}
        actions={getHostListActionSheetActions({
          host: actionTarget,
          state: actionTarget
            ? resolveHomeHostConnectionState(
                actionTarget.id,
                data.hostStates[actionTarget.id],
                data.autoConnectHostIds
              )
            : 'disconnected',
          hasEverConnected: actionTarget
            ? (data.hostLastConnected[actionTarget.id] ?? null) != null
            : false,
          onDismiss: () => setActionTarget(null),
          onReconnect: (hostId) => void forceReconnectHost?.(hostId),
          onDisconnect: disconnectHostClient,
          onDiagnostics: (hostId) =>
            data.router.push({ pathname: '/connection-log', params: { hostId } }),
          onEdit: openMobileHostEdit,
          onRemove: (host) => setConfirmRemove(host)
        })}
        onClose={() => setActionTarget(null)}
      />
      <ConfirmModal
        visible={confirmRemove != null}
        title="Remove Host"
        message={`Remove "${confirmRemove?.name}"? You can re-pair later.`}
        confirmLabel="Remove"
        destructive
        onConfirm={() => void handleRemove()}
        onCancel={() => setConfirmRemove(null)}
      />
      <RootTabBar active="hosts" pairedHostIds={pairedHostIds} />
    </SafeAreaView>
  )
}

const styles = themedStyleSheet(() => ({
  container: { flex: 1, backgroundColor: colors.bgBase },
  tabs: {
    width: '100%',
    alignSelf: 'center',
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.sm
  },
  feedActions: {
    width: '100%',
    alignSelf: 'center',
    borderTopWidth: 1,
    borderColor: colors.borderSubtle,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm
  }
}))
