import { useEffect, useRef, useState } from 'react'
import { Plus } from 'lucide-react'
import type { PluginHostInstallSource, PluginHostListEntry } from '../../../../preload/api-types'
import type { GlobalSettings } from '../../../../shared/global-settings-types'
import { PARTS_ONLY_CONSENT_PREFIX } from '../../../../shared/plugins/plugin-consent-state'
import { translate } from '@/i18n/i18n'
import { useShortcutKeyDetails } from '@/hooks/useShortcutLabel'
import { ShortcutKeyCombo } from '../ShortcutKeyCombo'
import {
  RAIL_PAGE_GUTTER_X,
  RAIL_PAGE_HIDE_NARROW,
  RailPage,
  RailPageHeader,
  RailPageScroll
} from '@/components/rail-page/RailPage'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'
import { Button } from '../ui/button'
import { ChatPluginSettingsRow } from './ChatPluginSettingsRow'
import { PluginConsentDialog } from './PluginConsentDialog'
import { PluginInstallDialog } from './PluginInstallDialog'
import { PluginProjectGrantDialog } from './PluginProjectGrantDialog'
import { PluginRemoveDialog } from './PluginRemoveDialog'
import { PluginRollbackDialog } from './PluginRollbackDialog'
import { PluginSettingsOverview } from './PluginSettingsOverview'
import { PluginApprovalContext } from './plugin-approval-context'
import { PluginApprovalDialogs } from './plugin-approval-dialogs'
import { PluginChatViewSettings } from './PluginChatViewSettings'
import { usePluginApprovals } from './plugin-approval-state'
import { usePluginApprovalRequest } from './plugin-approval-request'
import { usePluginStopChatsConfirm } from './plugin-stop-chats-confirm'
import { getPluginsSectionPresentation } from './plugins-search'
import { SettingsGroup } from './SettingsGroup'
import { SettingsSection } from './SettingsSection'
import { usePluginLogs } from './use-plugin-logs'
import { usePluginMarketplaceLifecycle } from './use-plugin-marketplace-lifecycle'

type PluginsSettingsSectionProps = {
  mounted: boolean
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => Promise<void>
  railPage?: boolean
}

function errorMessage(cause: unknown, fallback: string): string {
  console.warn('[plugins] settings action failed:', cause)
  return fallback
}

function stopAndTurnOffLabel(): string {
  return translate(
    'auto.components.settings.PluginStopChatsDialog.stopAndTurnOff',
    'Stop and turn off'
  )
}

function PluginsShortcutHint(): React.JSX.Element | null {
  const shortcut = useShortcutKeyDetails('view.plugins')
  return shortcut.keys.length > 0 ? <ShortcutKeyCombo {...shortcut} /> : null
}

export function PluginsSettingsSection({
  mounted,
  settings,
  updateSettings,
  railPage = false
}: PluginsSettingsSectionProps): React.JSX.Element {
  const [plugins, setPlugins] = useState<PluginHostListEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [retryingList, setRetryingList] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [installOpen, setInstallOpen] = useState(false)
  const [consentPluginId, setConsentPluginId] = useState<string | null>(null)
  const [removePluginId, setRemovePluginId] = useState<string | null>(null)
  const [grantPluginId, setGrantPluginId] = useState<string | null>(null)
  const [busyPluginKeys, setBusyPluginKeys] = useState<Set<string>>(() => new Set())
  const [featureBusy, setFeatureBusy] = useState(false)
  const [devPathsBusy, setDevPathsBusy] = useState(false)
  const [settingsError, setSettingsError] = useState<string | null>(null)
  const mountedRef = useRef(false)
  const listRequestRef = useRef(0)
  const overviewRef = useRef<HTMLDivElement>(null)

  const applyPluginList = (nextPlugins: PluginHostListEntry[]): void => {
    const installedPluginKeys = new Set(nextPlugins.map((plugin) => plugin.pluginKey))
    setPlugins(nextPlugins)
    setError(null)
    // Why: accepted discovery results own installed-plugin identity and invalidate stale UI state.
    setConsentPluginId((current) => (current && installedPluginKeys.has(current) ? current : null))
    setRemovePluginId((current) => (current && installedPluginKeys.has(current) ? current : null))
    setGrantPluginId((current) => (current && installedPluginKeys.has(current) ? current : null))
    setBusyPluginKeys(
      (current) => new Set([...current].filter((pluginKey) => installedPluginKeys.has(pluginKey)))
    )
  }

  const setPluginListError = (cause: unknown): void => {
    setError(
      errorMessage(
        cause,
        translate(
          'auto.components.settings.PluginsSettingsSection.loadFailed',
          'Could not load plugins.'
        )
      )
    )
  }

  const loadPluginList = async (
    request: Promise<PluginHostListEntry[]>
  ): Promise<PluginHostListEntry[] | null> => {
    const requestId = ++listRequestRef.current
    try {
      const nextPlugins = await request
      if (!mountedRef.current || requestId !== listRequestRef.current) {
        return null
      }
      applyPluginList(nextPlugins)
      return nextPlugins
    } catch (cause) {
      if (mountedRef.current && requestId === listRequestRef.current) {
        setPluginListError(cause)
      }
      return null
    }
  }

  const applyCompletedMutation = (nextPlugins: PluginHostListEntry[]): void => {
    if (!mountedRef.current) {
      return
    }
    // Why: a mutation result is authoritative at completion time, even when an earlier action
    // finishes after a later-started action or a passive refresh is still in flight.
    listRequestRef.current += 1
    applyPluginList(nextPlugins)
  }

  useEffect(() => {
    mountedRef.current = mounted
    if (!mounted) {
      // Why: hidden lazy panes must not resurrect dialogs or unresolved async state when reopened.
      setPlugins([])
      setLoading(true)
      setRetryingList(false)
      setError(null)
      setInstallOpen(false)
      setConsentPluginId(null)
      setRemovePluginId(null)
      setGrantPluginId(null)
      setBusyPluginKeys(new Set())
      setFeatureBusy(false)
      setDevPathsBusy(false)
      setSettingsError(null)
    }
    return () => {
      mountedRef.current = false
      listRequestRef.current += 1
    }
  }, [mounted])

  useEffect(() => {
    if (!mounted || !settings.pluginSystemEnabled) {
      return
    }
    setLoading(true)
    const load = async (): Promise<void> => {
      await loadPluginList(window.api.plugins.list())
      if (mountedRef.current) {
        setLoading(false)
      }
    }
    void load()
    const unsubscribe = window.api.plugins.onChanged(() => {
      void loadPluginList(window.api.plugins.list())
    })
    return () => {
      listRequestRef.current += 1
      unsubscribe()
    }
  }, [mounted, settings.pluginSystemEnabled])

  const marketplaceLifecycle = usePluginMarketplaceLifecycle({
    mounted,
    mountedRef,
    plugins,
    applyCompletedMutation,
    setPluginListError,
    setConsentPluginId,
    setBusyPluginKeys
  })
  const pluginLogs = usePluginLogs(mounted, mountedRef, plugins)
  const approvals = usePluginApprovals(
    mounted && settings.pluginSystemEnabled,
    plugins,
    consentPluginId !== null
  )
  const { openWaiting } = approvals
  const { stopThenRun, stopDialog } = usePluginStopChatsConfirm()
  const consentRequest = usePluginApprovalRequest((state) => state.consentPluginKey)
  const approvalRequest = usePluginApprovalRequest((state) => state.request)
  useEffect(() => {
    if (
      !mounted ||
      loading ||
      error !== null ||
      !settings.pluginSystemEnabled ||
      consentPluginId !== null ||
      approvals.review !== null ||
      approvals.opening ||
      approvalRequest !== null ||
      !consentRequest
    ) {
      return
    }
    const plugin = plugins.find((entry) => entry.pluginKey === consentRequest)
    usePluginApprovalRequest.setState({ consentPluginKey: null })
    if (plugin && (plugin.status === 'pending' || plugin.needsReconsent)) {
      setConsentPluginId(consentRequest)
    }
  }, [
    mounted,
    loading,
    error,
    settings.pluginSystemEnabled,
    consentPluginId,
    approvals.review,
    approvals.opening,
    approvalRequest,
    consentRequest,
    plugins
  ])

  // Why: base consent grants such a plugin nothing, so its review goes to the parts instead.
  const partsOnlyReviewKey = plugins.find(
    (plugin) =>
      plugin.pluginKey === consentPluginId &&
      plugin.consentFingerprint?.startsWith(PARTS_ONLY_CONSENT_PREFIX)
  )?.pluginKey
  useEffect(() => {
    if (partsOnlyReviewKey) {
      setConsentPluginId(null)
      openWaiting(partsOnlyReviewKey)
    }
  }, [partsOnlyReviewKey, openWaiting])

  const sectionPresentation = getPluginsSectionPresentation()

  if (!mounted) {
    return <SettingsSection id="plugins" {...sectionPresentation} />
  }

  const selectedConsentPlugin =
    plugins.find((plugin) => plugin.pluginKey === consentPluginId) ?? null
  const consentPlugin =
    !partsOnlyReviewKey && selectedConsentPlugin?.consentFingerprint ? selectedConsentPlugin : null
  const removePlugin = plugins.find((plugin) => plugin.pluginKey === removePluginId) ?? null

  // A freshly installed plugin that needs projects asks for them before its consent review.
  const grantPlugin =
    plugins.find((plugin) => plugin.pluginKey === grantPluginId) ??
    (selectedConsentPlugin?.needsProjectGrants ? selectedConsentPlugin : null)

  const grantProjects = async (
    pluginKey: string,
    projectKeys: string[],
    autoGrantFuture?: boolean
  ): Promise<void> => {
    const nextPlugins = await window.api.plugins.grantProjects?.({
      pluginKey,
      projectKeys,
      autoGrantFuture
    })
    if (!nextPlugins || !mountedRef.current) {
      return
    }
    applyCompletedMutation(nextPlugins)
    const granted = nextPlugins.find((plugin) => plugin.pluginKey === pluginKey)
    setGrantPluginId(null)
    setConsentPluginId(
      granted && (granted.status === 'pending' || granted.needsReconsent) ? pluginKey : null
    )
  }

  const toggleFeature = async (): Promise<void> => {
    setFeatureBusy(true)
    setSettingsError(null)
    setError(null)
    const apply = async (): Promise<void> => {
      await updateSettings({ pluginSystemEnabled: !settings.pluginSystemEnabled })
      await loadPluginList(window.api.plugins.refresh())
    }
    try {
      await (settings.pluginSystemEnabled ? stopThenRun({}, stopAndTurnOffLabel(), apply) : apply())
    } catch {
      if (mountedRef.current) {
        setSettingsError(
          translate(
            'auto.components.settings.PluginsSettingsSection.settingsUpdateFailed',
            'Could not save plugin settings.'
          )
        )
      }
    } finally {
      if (mountedRef.current) {
        setFeatureBusy(false)
      }
    }
  }

  const install = async (source: PluginHostInstallSource): Promise<void> => {
    const result = await window.api.plugins.install(source)
    if (!result.ok) {
      throw new Error(result.error)
    }
    await reviewInstalled(result.pluginKey)
  }
  const reviewInstalled = async (pluginKey: string) => {
    // Why: installation is not consent; select by id and wait for the authoritative list.
    setInstallOpen(false)
    setConsentPluginId(pluginKey)
    await loadPluginList(window.api.plugins.refresh())
  }

  const decideConsent = async (
    pluginKey: string,
    reviewedFingerprint: string,
    decision: 'approve' | 'keep-disabled'
  ): Promise<void> => {
    setBusyPluginKeys((current) => new Set(current).add(pluginKey))
    try {
      const nextPlugins = await window.api.plugins.consent({
        pluginKey,
        reviewedFingerprint,
        decision
      })
      applyCompletedMutation(nextPlugins)
      if (mountedRef.current) {
        setConsentPluginId(null)
        if (decision === 'approve') {
          openWaiting(pluginKey)
        }
      }
    } finally {
      if (mountedRef.current) {
        setBusyPluginKeys((current) => {
          const next = new Set(current)
          next.delete(pluginKey)
          return next
        })
      }
    }
  }

  const toggleEnabled = async (plugin: PluginHostListEntry): Promise<void> => {
    const enabled =
      plugin.status === 'running' ||
      plugin.status === 'restarting' ||
      plugin.status === 'idle' ||
      plugin.status === 'errored'
    setBusyPluginKeys((current) => new Set(current).add(plugin.pluginKey))
    const apply = async (stop: { stopRunning?: true }): Promise<void> => {
      const nextPlugins = await window.api.plugins.setEnabled({
        pluginKey: plugin.pluginKey,
        enabled: !enabled,
        ...stop
      })
      applyCompletedMutation(nextPlugins)
    }
    try {
      await (enabled
        ? stopThenRun({ pluginKey: plugin.pluginKey }, stopAndTurnOffLabel(), apply)
        : apply({}))
    } catch (cause) {
      if (mountedRef.current) {
        setPluginListError(cause)
      }
    } finally {
      if (mountedRef.current) {
        setBusyPluginKeys((current) => {
          const next = new Set(current)
          next.delete(plugin.pluginKey)
          return next
        })
      }
    }
  }

  const remove = async (pluginKey: string): Promise<void> => {
    setBusyPluginKeys((current) => new Set(current).add(pluginKey))
    try {
      const label = translate(
        'auto.components.settings.PluginStopChatsDialog.stopAndRemove',
        'Stop and remove'
      )
      await stopThenRun({ pluginKey }, label, async (stop) => {
        const nextPlugins = await window.api.plugins.remove({ pluginKey, ...stop })
        applyCompletedMutation(nextPlugins)
        if (mountedRef.current) {
          setRemovePluginId(null)
        }
      })
    } catch (cause) {
      if (mountedRef.current) {
        setPluginListError(cause)
      }
    } finally {
      if (mountedRef.current) {
        setBusyPluginKeys((current) => {
          const next = new Set(current)
          next.delete(pluginKey)
          return next
        })
      }
    }
  }

  const refresh = async (): Promise<void> => {
    await loadPluginList(window.api.plugins.refresh())
  }

  const retryList = async (): Promise<void> => {
    setRetryingList(true)
    try {
      await refresh()
    } finally {
      if (mountedRef.current) {
        setRetryingList(false)
      }
    }
  }

  const updateDevPaths = async (paths: string[]): Promise<void> => {
    setDevPathsBusy(true)
    setSettingsError(null)
    const apply = async (): Promise<void> => {
      await updateSettings({ devPluginPaths: paths })
      await loadPluginList(window.api.plugins.refresh())
    }
    // Paths are removed one at a time.
    const unlinked = plugins.find(
      ({ developmentFolder: folder }) =>
        folder && settings.devPluginPaths.includes(folder) && !paths.includes(folder)
    )
    try {
      if (unlinked) {
        const label = translate(
          'auto.components.settings.PluginStopChatsDialog.stopAndUnlink',
          'Stop and unlink'
        )
        await stopThenRun({ pluginKey: unlinked.pluginKey }, label, apply)
      } else {
        await apply()
      }
    } catch {
      const message = translate(
        'auto.components.settings.PluginsSettingsSection.settingsUpdateFailed',
        'Could not save plugin settings.'
      )
      if (mountedRef.current) {
        setSettingsError(message)
      }
      throw new Error(message)
    } finally {
      if (mountedRef.current) {
        setDevPathsBusy(false)
      }
    }
  }

  const showMarketplace = (): void => {
    overviewRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  }

  const featureEnabled = settings.pluginSystemEnabled
  const installLabel = translate(
    'auto.components.settings.PluginsSettingsSection.install',
    'Install plugin'
  )
  const headerAction = (
    <Button
      variant={railPage ? 'default' : 'outline'}
      size="sm"
      disabled={!featureEnabled || featureBusy}
      onClick={() => setInstallOpen(true)}
    >
      <Plus />
      <span className={railPage ? RAIL_PAGE_HIDE_NARROW : undefined}>{installLabel}</span>
    </Button>
  )
  const overview = (
    <PluginSettingsOverview
      featureEnabled={featureEnabled}
      featureBusy={featureBusy}
      settingsError={settingsError}
      loading={loading}
      error={error}
      plugins={plugins}
      busyPluginKeys={busyPluginKeys}
      openLogs={pluginLogs.openLogs}
      logsByPlugin={pluginLogs.logsByPlugin}
      devPaths={settings.devPluginPaths}
      devPathsBusy={devPathsBusy}
      onToggleFeature={() => void toggleFeature()}
      onRefresh={refresh}
      onReview={setConsentPluginId}
      onToggleEnabled={(entry) => void toggleEnabled(entry)}
      onToggleLogs={pluginLogs.toggleLogs}
      onMarketplaceInstalled={marketplaceLifecycle.reloadAfterMutation}
      onRollbackRequest={marketplaceLifecycle.requestRollback}
      onRemoveRequest={setRemovePluginId}
      onChooseProjects={window.api.plugins.grantProjects ? setGrantPluginId : undefined}
      railListRetry={railPage ? { busy: retryingList, retry: () => void retryList() } : undefined}
      onUpdateDevPaths={updateDevPaths}
    />
  )
  const content = (
    <>
      <div className="mb-4">
        <ChatPluginSettingsRow settings={settings} updateSettings={updateSettings} />
      </div>
      {approvals.loadFailed ? (
        <p className="mb-4 text-xs text-destructive">
          {translate(
            'auto.components.settings.PluginApproval.loadFailed',
            'Could not load plugin approvals.'
          )}
        </p>
      ) : null}
      <PluginApprovalContext.Provider value={approvals.context}>
        <div ref={overviewRef}>
          {railPage ? overview : <SettingsGroup bodyClassName="py-4">{overview}</SettingsGroup>}
        </div>
      </PluginApprovalContext.Provider>
      {featureEnabled && settings.chatPluginEnabled !== false ? (
        <div className="mt-6">
          <PluginChatViewSettings
            settings={settings}
            updateSettings={updateSettings}
            onBrowse={showMarketplace}
          />
        </div>
      ) : null}
      <PluginApprovalDialogs approvals={approvals} plugins={plugins} />
      {stopDialog}
      <PluginInstallDialog
        open={installOpen}
        onOpenChange={setInstallOpen}
        onInstall={install}
        onApplied={reviewInstalled}
      />
      <PluginConsentDialog
        key={consentPlugin?.pluginKey ?? 'closed'}
        plugin={consentPlugin}
        onDecision={decideConsent}
      />
      <PluginProjectGrantDialog
        key={`projects:${grantPlugin?.pluginKey ?? 'closed'}`}
        plugin={grantPlugin}
        onCancel={() => {
          setGrantPluginId(null)
          setConsentPluginId(null)
        }}
        onSave={grantProjects}
      />
      <PluginRemoveDialog
        plugin={removePlugin}
        busy={Boolean(removePlugin && busyPluginKeys.has(removePlugin.pluginKey))}
        onCancel={() => setRemovePluginId(null)}
        onConfirm={(pluginKey) => void remove(pluginKey)}
      />
      <PluginRollbackDialog
        plugin={marketplaceLifecycle.rollbackPlugin}
        busy={Boolean(
          marketplaceLifecycle.rollbackPlugin &&
          busyPluginKeys.has(marketplaceLifecycle.rollbackPlugin.pluginKey)
        )}
        error={marketplaceLifecycle.rollbackError}
        onCancel={marketplaceLifecycle.cancelRollback}
        onConfirm={(pluginKey) => void marketplaceLifecycle.confirmRollback(pluginKey)}
      />
    </>
  )
  if (railPage) {
    return (
      <RailPage role="main" data-plugins-page="">
        <RailPageHeader
          title={sectionPresentation.title}
          count={featureEnabled && !loading && !error && plugins.length > 0 ? plugins.length : null}
          actions={headerAction}
        >
          <Badge variant="outline" className="text-muted-foreground">
            {sectionPresentation.badge}
          </Badge>
        </RailPageHeader>
        <RailPageScroll className={cn(RAIL_PAGE_GUTTER_X, 'py-6')}>
          <p className="mb-4 text-sm text-muted-foreground">{sectionPresentation.description}</p>
          {content}
        </RailPageScroll>
      </RailPage>
    )
  }
  return (
    <SettingsSection
      id="plugins"
      {...sectionPresentation}
      badgeAccessory={<PluginsShortcutHint />}
      headerAction={headerAction}
    >
      {content}
    </SettingsSection>
  )
}
