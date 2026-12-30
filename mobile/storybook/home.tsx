import { useState, type ReactNode } from 'react'
import { Modal, Pressable, ScrollView, View } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import type { UsagePercentageDisplay } from '../../src/shared/usage-percentage-display'
import { ActionSheetContent } from '../src/components/ActionSheetModal'
import { ConfirmContent } from '../src/components/ConfirmModal'
import { MobileHomeQuickActions } from '../src/components/MobileHomeQuickActions'
import { MobileSegmentedControl } from '../src/components/MobileSegmentedControl'
import { bottomDrawerStyles } from '../src/components/bottom-drawer-styles'
import { ConnectionDiagnosticsScreen } from '../src/diagnostics/connection-diagnostics-screen'
import { MobileHomeAutomations } from '../src/home/MobileHomeAutomations'
import { MobileHomeEmptyState } from '../src/home/MobileHomeEmptyState'
import { MobileHomeHostList } from '../src/home/MobileHomeHostList'
import { MobileHomeListFooter } from '../src/home/MobileHomeListFooter'
import { MobileHomeSection } from '../src/home/MobileHomeSection'
import { MobileHomeTopBar } from '../src/home/MobileHomeTopBar'
import { MobileHomeUsageView } from '../src/home/MobileHomeUsageView'
import type { HomeUsageProvider } from '../src/home/home-usage-providers'
import { getHostListActionSheetActions } from '../src/host-list-action-sheet-actions'
import { hostNewWorktreeRoute } from '../src/host-route-action-state'
import { useMobileTranslation } from '../src/i18n/use-mobile-translation'
import { useResponsiveLayout } from '../src/layout/responsive-layout'
import { RootTabBarView } from '../src/navigation/RootTabBarView'
import { EditHostView } from '../src/settings/EditHostView'
import { SettingsMenuContent } from '../src/settings/settings-menu-screen'
import { colors, spacing } from '../src/theme/mobile-theme'
import { themedStyleSheet } from '../src/theme/themed-styles'
import { hostEndpointLabel } from '../src/transport/host-endpoint-label'
import { displayHostEndpoint } from '../src/transport/host-endpoint'
import { resolveHostEndpointEdit } from '../src/transport/host-endpoint-edit'
import type { ConnectionState, HostCatalogEntry, HostProfile } from '../src/transport/types'
import type { HomeWorktreeSummary } from '../src/worktree/home-worktree-info'

const lastConnected = Date.UTC(2026, 0, 15, 14, 30)
const studio: HostProfile = {
  id: 'studio-mac',
  name: 'Studio Mac',
  lastKnownMachineName: 'Studio Mac',
  lastKnownHostPlatform: 'darwin',
  endpoint: 'ws://studio-mac.example:6768',
  deviceToken: 'storybook-only',
  publicKeyB64: 'c3Rvcnlib29r',
  lastConnected
}
const travel: HostProfile = {
  ...studio,
  id: 'travel-laptop',
  name: 'Travel Laptop',
  lastKnownMachineName: 'Travel Laptop',
  lastKnownHostPlatform: 'linux',
  endpoint: 'ws://travel-laptop.example:6768'
}
const workspace: HomeWorktreeSummary = {
  worktreeId: 'docs',
  repo: 'quirky',
  branch: 'docs/mobile-guide',
  displayName: 'Mobile guide',
  liveTerminalCount: 2
}
const usageProviders: HomeUsageProvider[] = [
  {
    id: 'claude',
    label: 'Claude',
    limits: {
      provider: 'claude',
      session: { windowMinutes: 300, usedPercent: 42, resetsAt: null, resetDescription: null },
      weekly: { windowMinutes: 10080, usedPercent: 18, resetsAt: null, resetDescription: null },
      updatedAt: lastConnected,
      error: null,
      status: 'ok'
    }
  }
]
const usageStats = {
  totalAgentsSpawned: 58,
  totalPRsCreated: 12,
  totalAgentTimeMs: 31_800_000,
  firstEventAt: lastConnected
}

function catalogEntry(
  host: HostProfile,
  credentialStatus: HostCatalogEntry['credentialStatus']
): HostCatalogEntry {
  const { deviceToken: _deviceToken, ...entry } = host
  return { ...entry, credentialStatus, profile: credentialStatus === 'ready' ? host : null }
}

function initialHosts(state: string) {
  switch (state) {
    case 'empty':
    case 'automations':
      return []
    case 'failed-credentials':
      return [catalogEntry(studio, 'missing')]
    case 'credentials-unavailable':
      return [catalogEntry(studio, 'temporarily-unavailable')]
    case 'authentication-rejected':
      return [catalogEntry(studio, 'ready')]
    default:
      return [catalogEntry(studio, 'ready'), catalogEntry(travel, 'ready')]
  }
}

type Tab = 'feed' | 'usage' | 'automations' | 'settings'
type HostToRemove = Pick<HostProfile, 'id' | 'name'>
type Detail = { kind: 'edit' | 'diagnostics'; host: HostProfile }

function HostEditor({
  host,
  onSave,
  onBack
}: {
  host: HostProfile
  onSave: (host: HostProfile) => void
  onBack: () => void
}) {
  const [name, setName] = useState(host.personalName ?? '')
  const [address, setAddress] = useState(() => displayHostEndpoint(host.endpoint))
  const endpointEdit = resolveHostEndpointEdit(host.endpoint, address)
  const personalName = name.trim()
  return (
    <EditHostView
      host={host}
      loadError={null}
      name={name}
      address={address}
      endpointEdit={endpointEdit}
      saveError={null}
      saving={false}
      canSave={
        endpointEdit.kind !== 'invalid' &&
        (personalName !== (host.personalName ?? '') || endpointEdit.kind === 'changed')
      }
      onNameChange={setName}
      onAddressChange={setAddress}
      onSave={() => {
        if (endpointEdit.kind !== 'invalid') {
          onSave({
            ...host,
            personalName: personalName || undefined,
            name: personalName || host.lastKnownMachineName || host.name,
            endpoint: endpointEdit.endpoint
          })
        }
      }}
      onBack={onBack}
    />
  )
}

function HostDrawer({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  const { isWideLayout, modalMaxWidth } = useResponsiveLayout()
  const { bottom } = useSafeAreaInsets()
  return (
    <Modal visible transparent onRequestClose={onClose}>
      <View style={[bottomDrawerStyles.anchor, isWideLayout && bottomDrawerStyles.anchorWide]}>
        <View style={bottomDrawerStyles.backdrop}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Dismiss"
            style={bottomDrawerStyles.backdropPressable}
            onPress={onClose}
          />
        </View>
        <View
          style={[
            bottomDrawerStyles.drawer,
            styles.drawer,
            {
              maxWidth: isWideLayout ? modalMaxWidth : undefined,
              paddingBottom: bottom + spacing.lg
            }
          ]}
        >
          <ScrollView keyboardShouldPersistTaps="handled">{children}</ScrollView>
        </View>
      </View>
    </Modal>
  )
}

function HomeScene({ state }: { state: string }) {
  const { isWideLayout, contentMaxWidth } = useResponsiveLayout()
  const { bottom } = useSafeAreaInsets()
  const t = useMobileTranslation()
  const [tab, setTab] = useState<Tab>(state === 'usage' || state === 'automations' ? state : 'feed')
  const [usageDisplay, setUsageDisplay] = useState<UsagePercentageDisplay>('used')
  const [hosts, setHosts] = useState(() => initialHosts(state))
  const [hostStates, setHostStates] = useState<Record<string, ConnectionState>>(() => ({
    [studio.id]:
      state === 'authentication-rejected'
        ? 'auth-failed'
        : state === 'failed-credentials' || state === 'credentials-unavailable'
          ? 'disconnected'
          : 'connected',
    [travel.id]: 'disconnected'
  }))
  const [actionTarget, setActionTarget] = useState<HostProfile | null>(
    state === 'host-actions' ? studio : null
  )
  const [confirmRemove, setConfirmRemove] = useState<HostToRemove | null>(
    state === 'remove-host' ? studio : null
  )
  const [detail, setDetail] = useState<Detail | null>(null)
  const [countsProvenAt] = useState(Date.now)
  // Record navigation requests without following them into a router, device API or external site.
  const [request, setRequest] = useState<string>()
  const [copiedReport, setCopiedReport] = useState<string>()
  const connectDesktop = () => setRequest('/pair-scan')
  const connectedHosts = hosts.flatMap((host) =>
    host.profile && hostStates[host.id] === 'connected' ? [host.profile] : []
  )
  const hasWorkspace = hosts.some((host) => host.id === studio.id && host.profile !== null)
  const rootHostPresent = state === 'root-navigation' && hasWorkspace
  const bottomInset = rootHostPresent ? 0 : bottom
  const usageHost = connectedHosts.find((host) => host.id === studio.id)
  const resume = hasWorkspace
    ? { hostId: studio.id, worktree: workspace, actionable: hostStates[studio.id] === 'connected' }
    : null

  function openHost(host: HostCatalogEntry) {
    if (host.credentialStatus === 'missing') {
      connectDesktop()
    } else if (host.credentialStatus === 'temporarily-unavailable') {
      setRequest(`retry-credentials:${host.id}`)
    } else {
      setRequest(`/h/${host.id}`)
    }
  }

  function openHostActions(host: HostCatalogEntry) {
    if (host.profile) {
      setActionTarget(host.profile)
    } else {
      setConfirmRemove(host)
    }
  }

  const closeActions = () => setActionTarget(null)
  const closeRemove = () => setConfirmRemove(null)
  const tabs: { value: Tab; label: string }[] = [
    { value: 'feed', label: t('home.tabs.feed', 'Feed') },
    { value: 'usage', label: t('home.tabs.usage', 'Usage') },
    { value: 'automations', label: t('home.tabs.automations', 'Automations') },
    { value: 'settings', label: t('common.settings', 'Settings') }
  ]

  if (detail?.kind === 'edit') {
    return (
      <HostEditor
        host={detail.host}
        onBack={() => setDetail(null)}
        onSave={(updated) => {
          setHosts((current) =>
            current.map((host) => (host.id === updated.id ? catalogEntry(updated, 'ready') : host))
          )
          setDetail(null)
        }}
      />
    )
  }
  if (detail?.kind === 'diagnostics') {
    const { host } = detail
    const connection = hostStates[host.id] ?? 'disconnected'
    return (
      <ConnectionDiagnosticsScreen
        host={host}
        state={connection}
        reconnectAttempts={0}
        activePath={connection === 'connected' ? 'lan' : undefined}
        entries={[]}
        device={{
          async report() {
            return {
              report: `${host.name}\n${host.endpoint}\n${connection}`,
              appVersion: '0.0.0-storybook',
              platform: 'web'
            }
          }
        }}
        writeClipboard={async (report) => setCopiedReport(report)}
        onBack={() => setDetail(null)}
      />
    )
  }

  const requestData = { dataSet: { lastRequest: request, copiedReport } }

  return (
    <SafeAreaView edges={['top']} style={styles.container}>
      <MobileHomeTopBar />
      <View {...requestData} style={[styles.tabs, { maxWidth: contentMaxWidth }]}>
        <MobileSegmentedControl segments={tabs} selected={tab} onSelect={setTab} fill />
      </View>
      {tab === 'feed' ? (
        hosts.length === 0 ? (
          <MobileHomeEmptyState
            bottomInset={bottomInset}
            contentMaxWidth={contentMaxWidth}
            isWideLayout={isWideLayout}
            onPairDesktop={connectDesktop}
          />
        ) : (
          <>
            <MobileHomeHostList
              autoConnectHostIds={[]}
              contentMaxWidth={contentMaxWidth}
              footer={
                <MobileHomeListFooter
                  connectedHosts={connectedHosts}
                  resumeCard={resume}
                  taskProvidersByHost={{ [studio.id]: ['github', 'linear'] }}
                  onOpenResume={(card) =>
                    setRequest(`/h/${card.hostId}/session/${card.worktree.worktreeId}`)
                  }
                  onOpenTasks={(hostId, provider) =>
                    setRequest(`tasks:${hostId}:${provider ?? 'all'}`)
                  }
                />
              }
              hostAttempts={{}}
              hostLastConnected={{ [studio.id]: lastConnected, [travel.id]: lastConnected }}
              hostConnections={{ [studio.id]: { hostId: studio.id, path: 'lan' } }}
              hosts={hosts}
              hostStates={hostStates}
              isWideLayout={isWideLayout}
              worktreeInfo={
                hasWorkspace
                  ? {
                      [studio.id]: {
                        hostId: studio.id,
                        totalWorktrees: 4,
                        activeCount: 2,
                        lastActiveWorktree: workspace,
                        countsProvenAt
                      }
                    }
                  : {}
              }
              onOpen={openHost}
              onLongPress={openHostActions}
              onOpenActions={openHostActions}
            />
            <View
              style={[
                styles.feedActions,
                { maxWidth: contentMaxWidth, paddingBottom: bottomInset + spacing.sm }
              ]}
            >
              <MobileHomeQuickActions
                connectedHosts={connectedHosts}
                onCreateWorkspace={(hostId) => setRequest(hostNewWorktreeRoute(hostId))}
                onPairDesktop={connectDesktop}
              />
            </View>
          </>
        )
      ) : (
        <MobileHomeSection bottomInset={bottomInset} contentMaxWidth={contentMaxWidth}>
          {tab === 'usage' ? (
            <MobileHomeUsageView
              accountsHosts={usageHost ? [{ host: usageHost, providers: usageProviders }] : []}
              stats={hasWorkspace ? usageStats : null}
              statsLastKnown={usageHost === undefined}
              display={usageDisplay}
              onSelectDisplay={setUsageDisplay}
              onOpenAccounts={(hostId) => setRequest(`/h/${hostId}/accounts`)}
            />
          ) : tab === 'automations' ? (
            <MobileHomeAutomations hosts={[]} clients={[]} />
          ) : (
            <SettingsMenuContent push={setRequest} openExternal={async (url) => setRequest(url)} />
          )}
        </MobileHomeSection>
      )}
      {actionTarget && (
        <HostDrawer onClose={closeActions}>
          <ActionSheetContent
            title={actionTarget.name}
            message={hostEndpointLabel(actionTarget.endpoint)}
            actions={getHostListActionSheetActions({
              host: actionTarget,
              state: hostStates[actionTarget.id] ?? 'disconnected',
              hasEverConnected: true,
              onDismiss: closeActions,
              onReconnect: (hostId) =>
                setHostStates((current) =>
                  current[hostId] === 'auth-failed'
                    ? current
                    : { ...current, [hostId]: 'connected' }
                ),
              onDisconnect: (hostId) =>
                setHostStates((current) => ({
                  ...current,
                  [hostId]: 'disconnected'
                })),
              onDiagnostics: () => setDetail({ kind: 'diagnostics', host: actionTarget }),
              onEdit: () => setDetail({ kind: 'edit', host: actionTarget }),
              onRemove: setConfirmRemove
            })}
            onClose={closeActions}
          />
        </HostDrawer>
      )}
      {confirmRemove && (
        <HostDrawer onClose={closeRemove}>
          <ConfirmContent
            title="Remove Host"
            message={`Remove "${confirmRemove.name}"? You can re-pair later.`}
            confirmLabel="Remove"
            destructive
            onConfirm={() =>
              setHosts((current) => current.filter((host) => host.id !== confirmRemove.id))
            }
            onCancel={closeRemove}
          />
        </HostDrawer>
      )}
      {rootHostPresent && (
        <RootTabBarView
          active="hosts"
          hasAvatar
          hasBots
          needsYouCount={3}
          bottomInset={bottom}
          onOpen={setRequest}
        />
      )}
    </SafeAreaView>
  )
}

export default function Home({ state }: { state: string }) {
  return <HomeScene key={state} state={state} />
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
  },
  drawer: { width: '100%', maxHeight: '90%', paddingTop: spacing.lg }
}))
