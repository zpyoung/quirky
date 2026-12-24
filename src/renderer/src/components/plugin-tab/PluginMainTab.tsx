import React, { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { SECURITY_SURFACE_CLASS } from '@/components/ui/security-surface'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import { useAppStore } from '@/store'
import { ensurePluginPanelsLoaded, usePluginPanelsStore } from '@/store/plugin-panels'
import type { PluginHostListEntry } from '../../../../preload/api-types'
import { usePluginApprovalRequest } from '../settings/plugin-approval-request'
import PluginPanel from '../right-sidebar/PluginPanel'

type PluginMainTabProps = {
  tabKey: string
  tabId: string
}

type PluginHostService = NonNullable<PluginHostListEntry['services']>[number]

type ServiceStatusPush = { state: PluginHostService['state']; detail?: string }

function pluginKeyFromTabKey(tabKey: string): string {
  return tabKey.slice('plugin:'.length).split('/')[0] ?? tabKey
}

/** Takes the person to the plugin's permission review on the Plugins page; enabling never skips it. */
function openPluginReview(pluginKey: string): void {
  usePluginApprovalRequest.setState({ consentPluginKey: pluginKey })
  const { openSettingsPage, openSettingsTarget } = useAppStore.getState()
  openSettingsPage()
  openSettingsTarget({ pane: 'plugins', repoId: null, sectionId: 'plugins' })
}

function formatRetryCountdown(remainingMs: number): string {
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000))
  const seconds = String(totalSeconds % 60).padStart(2, '0')
  return `${Math.floor(totalSeconds / 60)}:${seconds}`
}

function useNowWhile(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) {
      return
    }
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [active])
  return now
}

type LiveServiceState = {
  base: PluginHostService[] | undefined
  projection: PluginHostService[] | null
  statusById: Record<string, ServiceStatusPush>
}

/** Service state for one plugin: the list projection, kept fresh by status pushes and projection updates. */
function useServiceView(entry: PluginHostListEntry | null): PluginHostService[] {
  const pluginKey = entry?.pluginKey ?? null
  const listedServices = entry?.services
  const [live, setLive] = useState<LiveServiceState | null>(null)

  useEffect(() => {
    if (!pluginKey) {
      return
    }
    // A fresh list projection supersedes whatever the live updates were layered on.
    const layer = (current: LiveServiceState | null): LiveServiceState =>
      current !== null && current.base === listedServices
        ? current
        : { base: listedServices, projection: null, statusById: {} }
    const unsubscribePush = window.api?.plugins?.onPanelPush?.((push) => {
      if (push.pluginKey === pluginKey && push.kind === 'service-status') {
        setLive((current) => {
          const next = layer(current)
          return {
            ...next,
            statusById: {
              ...next.statusById,
              [push.serviceId]: { state: push.state, detail: push.detail }
            }
          }
        })
      }
    })
    const unsubscribeServices = window.api?.plugins?.onServicesChanged?.((event) => {
      if (event.pluginKey === pluginKey) {
        setLive({ base: listedServices, projection: event.services, statusById: {} })
      }
    })
    return () => {
      unsubscribePush?.()
      unsubscribeServices?.()
    }
  }, [listedServices, pluginKey])

  const current = live?.base === listedServices ? live : null
  return (current?.projection ?? listedServices ?? []).map((service) => ({
    ...service,
    state: current?.statusById[service.id]?.state ?? service.state
  }))
}

function pickAttentionService(services: PluginHostService[]): PluginHostService | null {
  return (
    services.find((service) => service.state === 'failed') ??
    services.find((service) => service.state === 'restarting') ??
    services.find((service) => service.state === 'starting') ??
    null
  )
}

function ServiceStatusStrip({
  pluginKey,
  service
}: {
  pluginKey: string
  service: PluginHostService
}): React.JSX.Element {
  const failed = service.state === 'failed'
  const [restarting, setRestarting] = useState(false)
  const now = useNowWhile(failed && service.nextRetryAt !== null)

  const restart = (): void => {
    setRestarting(true)
    window.api.plugins.restartService(pluginKey, service.id).catch((error: unknown) => {
      setRestarting(false)
      toast.error(error instanceof Error ? error.message : String(error))
    })
  }

  const stderrTail = failed ? service.stderrTail.slice(-20) : []
  const crashed =
    service.consecutiveFailures === 1
      ? translate(
          'auto.components.plugin.tab.PluginMainTab.crashedOnce',
          'Service {{value0}} crashed.',
          {
            value0: service.id
          }
        )
      : translate(
          'auto.components.plugin.tab.PluginMainTab.crashedTimes',
          'Service {{value0}} crashed {{value1}} times.',
          { value0: service.id, value1: service.consecutiveFailures }
        )

  return (
    <div className={cn(SECURITY_SURFACE_CLASS, 'shrink-0 border-b border-border')}>
      <div
        role="status"
        className={cn(
          'flex items-center gap-2 px-3 py-1.5 text-xs',
          failed
            ? 'bg-status-warning-background text-status-warning-foreground'
            : 'bg-muted text-muted-foreground'
        )}
      >
        <span className="min-w-0 flex-1 truncate">
          {failed
            ? crashed
            : service.state === 'restarting'
              ? translate(
                  'auto.components.plugin.tab.PluginMainTab.restarting',
                  'Restarting service {{value0}}...',
                  { value0: service.id }
                )
              : translate(
                  'auto.components.plugin.tab.PluginMainTab.starting',
                  'Starting service {{value0}}...',
                  { value0: service.id }
                )}
          {failed && service.nextRetryAt !== null
            ? ` ${translate(
                'auto.components.plugin.tab.PluginMainTab.nextRetry',
                'Next retry in {{value0}}.',
                { value0: formatRetryCountdown(service.nextRetryAt - now) }
              )}`
            : null}
        </span>
        {failed ? (
          <Button variant="outline" size="xs" disabled={restarting} onClick={restart}>
            {translate('auto.components.plugin.tab.PluginMainTab.restartNow', 'Restart now')}
          </Button>
        ) : null}
      </div>
      {stderrTail.length > 0 ? (
        <div className="px-3 py-2">
          <div className="mb-1 text-xs text-muted-foreground">
            {translate(
              'auto.components.plugin.tab.PluginMainTab.lastStderr',
              'Last stderr from {{value0}}',
              { value0: service.id }
            )}
          </div>
          <pre className="scrollbar-sleek max-h-40 overflow-auto rounded-md bg-code-background p-2 font-mono text-xs text-foreground">
            {stderrTail.join('\n')}
          </pre>
        </div>
      ) : null}
    </div>
  )
}

function PluginTabPlaceholder({
  title,
  description,
  action
}: {
  title: string
  description: string
  action?: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      className={cn(
        SECURITY_SURFACE_CLASS,
        'flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-background p-6 text-center'
      )}
    >
      <div className="text-sm font-medium text-foreground">{title}</div>
      <div className="max-w-sm text-xs text-muted-foreground">{description}</div>
      {action}
    </div>
  )
}

/** Workspace-tab host for a plugin panel: Quirky-owned service status and placeholders around the sandboxed frame. */
export function PluginMainTab({ tabKey, tabId }: PluginMainTabProps): React.JSX.Element {
  const plugins = usePluginPanelsStore((state) => state.plugins)
  const fetchStatus = usePluginPanelsStore((state) => state.fetchStatus)
  const [enabling, setEnabling] = useState(false)

  useEffect(() => {
    ensurePluginPanelsLoaded()
  }, [])

  const entry =
    plugins.find((plugin) => plugin.panels.some((panel) => panel.tabKey === tabKey)) ?? null
  const services = useServiceView(entry)

  if (!entry) {
    if (fetchStatus === 'error') {
      return <PluginPanel tabKey={tabKey} tabId={tabId} />
    }
    if (fetchStatus !== 'ready') {
      return (
        <div className="flex min-h-0 flex-1 items-center justify-center p-6 text-sm text-muted-foreground">
          {translate('auto.components.plugin.tab.PluginMainTab.loading', 'Loading plugin...')}
        </div>
      )
    }
    return (
      <PluginTabPlaceholder
        title={translate(
          'auto.components.plugin.tab.PluginMainTab.notInstalledTitle',
          'This plugin is not installed'
        )}
        description={translate(
          'auto.components.plugin.tab.PluginMainTab.notInstalledBody',
          'Install {{value0}} to use this tab, or close it.',
          { value0: pluginKeyFromTabKey(tabKey) }
        )}
      />
    )
  }

  if (entry.status === 'pending') {
    return (
      <PluginTabPlaceholder
        title={translate(
          'components.pluginTab.review.title',
          '{{value0}} is waiting for your review',
          { value0: entry.name }
        )}
        description={
          entry.needsReconsent
            ? translate(
                'components.pluginTab.review.updateBody',
                'Its update asks for permissions you have not approved yet. Review them to show this tab.'
              )
            : translate(
                'components.pluginTab.review.firstBody',
                'Review what it asks for to turn it on and show this tab.'
              )
        }
        action={
          <Button size="sm" onClick={() => openPluginReview(entry.pluginKey)}>
            {translate('components.pluginTab.review.action', 'Review')}
          </Button>
        }
      />
    )
  }

  if (entry.status === 'disabled') {
    const enable = (): void => {
      setEnabling(true)
      window.api.plugins
        .setEnabled({ pluginKey: entry.pluginKey, enabled: true })
        .then((nextPlugins) => {
          const next = nextPlugins.find((plugin) => plugin.pluginKey === entry.pluginKey)
          if (next?.status === 'pending') {
            openPluginReview(entry.pluginKey)
          }
        })
        .catch((error: unknown) => {
          toast.error(error instanceof Error ? error.message : String(error))
        })
        .finally(() => setEnabling(false))
    }
    return (
      <PluginTabPlaceholder
        title={translate(
          'auto.components.plugin.tab.PluginMainTab.disabledTitle',
          '{{value0}} is disabled',
          { value0: entry.name }
        )}
        description={translate(
          'auto.components.plugin.tab.PluginMainTab.disabledBody',
          'Enable the plugin to show this tab.'
        )}
        action={
          <Button size="sm" disabled={enabling} onClick={enable}>
            {translate('auto.components.plugin.tab.PluginMainTab.enable', 'Enable')}
          </Button>
        }
      />
    )
  }

  const attentionService = pickAttentionService(services)
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {attentionService ? (
        <ServiceStatusStrip
          key={`${attentionService.id}:${attentionService.state}:${attentionService.consecutiveFailures}`}
          pluginKey={entry.pluginKey}
          service={attentionService}
        />
      ) : null}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <PluginPanel tabKey={tabKey} tabId={tabId} />
      </div>
    </div>
  )
}
