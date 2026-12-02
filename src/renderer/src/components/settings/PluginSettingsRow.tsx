import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  BadgeCheck,
  FileText,
  Loader2,
  MoreHorizontal,
  RotateCcw,
  RefreshCw,
  Trash2
} from 'lucide-react'
import type { PluginHostListEntry, PluginHostLogLine } from '../../../../preload/api-types'
import { matchServiceEnvNames } from '../../../../shared/plugins/plugin-service-manifest'
import { PluginServiceEnvList, type PluginHostService } from './PluginServiceEnvList'
import { Input } from '../ui/input'
import { translate } from '@/i18n/i18n'
import { PluginCatalogAvatar } from '../plugin-catalog/PluginCatalogAvatar'
import { invalidPluginErrorMessage } from './plugin-error-presentation'
import { cn } from '@/lib/utils'
import { Badge } from '../ui/badge'
import { Button } from '../ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '../ui/dropdown-menu'
import { SettingsSwitch } from './SettingsFormControls'

export type PluginLogsState = {
  loading: boolean
  lines?: PluginHostLogLine[]
  error?: string
}

type PluginSettingsRowProps = {
  plugin: PluginHostListEntry
  busy: boolean
  logsOpen: boolean
  logsState?: PluginLogsState
  onReview: (pluginKey: string) => void
  onToggleEnabled: (plugin: PluginHostListEntry) => void
  onToggleLogs: (pluginKey: string) => void
  onRollbackRequest: (pluginKey: string) => void
  onRemoveRequest: (pluginKey: string) => void
}

function statusPresentation(plugin: PluginHostListEntry): { label: string; className: string } {
  if (plugin.needsReconsent || plugin.status === 'pending') {
    return {
      label: translate('auto.components.settings.PluginSettingsRow.needsReview', 'Needs review'),
      className: 'border-foreground/20 bg-foreground/8 text-foreground'
    }
  }
  if (plugin.status === 'restarting') {
    return {
      label: translate('auto.components.settings.PluginSettingsRow.restarting', 'Restarting'),
      className: 'border-foreground/20 bg-foreground/8 text-foreground'
    }
  }
  if (plugin.status === 'errored' || plugin.status === 'invalid') {
    return {
      label:
        plugin.status === 'invalid'
          ? translate('auto.components.settings.PluginSettingsRow.invalid', 'Invalid')
          : translate('auto.components.settings.PluginSettingsRow.error', 'Error'),
      className: 'border-destructive/25 bg-destructive/8 text-destructive'
    }
  }
  if (plugin.status === 'disabled') {
    return {
      label: translate('auto.components.settings.PluginSettingsRow.disabled', 'Disabled'),
      className: 'border-border bg-muted/40 text-muted-foreground'
    }
  }
  return {
    label:
      plugin.status === 'running'
        ? translate('auto.components.settings.PluginSettingsRow.running', 'Running')
        : translate('auto.components.settings.PluginSettingsRow.enabled', 'Enabled'),
    className: 'border-status-success-border bg-status-success-background text-status-success'
  }
}

const NO_SERVICES: PluginHostService[] = []

function formatDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.round(totalSeconds))
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  if (hours > 0) {
    return `${hours}h ${minutes}m`
  }
  if (minutes > 0) {
    return `${minutes}m`
  }
  return `${seconds}s`
}

function formatCountdown(totalSeconds: number): string {
  const seconds = Math.max(0, Math.round(totalSeconds))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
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

/** The plugin's services, kept current from push updates between list refreshes. */
function useLiveServices(plugin: PluginHostListEntry): PluginHostService[] {
  const listed = plugin.services
  const [live, setLive] = useState<{
    base: PluginHostService[] | undefined
    services: PluginHostService[]
  } | null>(null)
  useEffect(() => {
    return window.api?.plugins?.onServicesChanged?.((event) => {
      if (event.pluginKey === plugin.pluginKey) {
        setLive({ base: listed, services: event.services })
      }
    })
  }, [listed, plugin.pluginKey])
  return (live !== null && live.base === listed ? live.services : listed) ?? NO_SERVICES
}

/** When each service was seen starting; a service already running when first seen has no entry. */
function useRunningSince(services: PluginHostService[]): Map<string, number> {
  const [since, setSince] = useState(() => new Map<string, number>())
  const sinceRef = useRef(since)
  const previous = useRef(new Map<string, PluginHostService['state']>())
  useEffect(() => {
    const next = new Map(sinceRef.current)
    for (const service of services) {
      const before = previous.current.get(service.id)
      if (service.state !== 'running') {
        next.delete(service.id)
      } else if (before !== undefined && before !== 'running') {
        next.set(service.id, Date.now())
      }
      previous.current.set(service.id, service.state)
    }
    sinceRef.current = next
    setSince(next)
  }, [services])
  return since
}

function ServiceStatusBadge({
  services,
  runningSince
}: {
  services: PluginHostService[]
  runningSince: Map<string, number>
}): React.JSX.Element | null {
  const failed = services.find((service) => service.state === 'failed')
  const restarting = services.find((service) => service.state === 'restarting')
  const starting = services.find((service) => service.state === 'starting')
  const running = services.find((service) => service.state === 'running')
  const attention = failed ?? restarting
  const now = useNowWhile(attention?.nextRetryAt != null || running !== undefined)
  if (services.length === 0 || (!attention && !starting && !running)) {
    return null
  }
  let label: string
  let className: string
  if (attention) {
    const retry =
      attention.nextRetryAt === null ? null : formatCountdown((attention.nextRetryAt - now) / 1000)
    label = retry
      ? translate(
          'auto.components.settings.PluginSettingsRow.serviceFailingRetry',
          'Service failing · retry in {{value0}}',
          { value0: retry }
        )
      : translate('auto.components.settings.PluginSettingsRow.serviceFailing', 'Service failing')
    className = 'border-destructive/25 bg-destructive/8 text-destructive'
  } else if (starting) {
    label = translate(
      'auto.components.settings.PluginSettingsRow.serviceStarting',
      'Service starting'
    )
    className = 'border-foreground/20 bg-foreground/8 text-foreground'
  } else {
    const startedAt = running ? runningSince.get(running.id) : undefined
    label =
      startedAt === undefined
        ? translate('auto.components.settings.PluginSettingsRow.serviceRunning', 'Service running')
        : translate(
            'auto.components.settings.PluginSettingsRow.serviceRunningUptime',
            'Service running · {{value0}}',
            { value0: formatDuration((now - startedAt) / 1000) }
          )
    className = 'border-status-success-border bg-status-success-background text-status-success'
  }
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium',
        className
      )}
      data-service-status
    >
      {label}
    </span>
  )
}

function saveSecret(pluginKey: string, name: string, value: string): Promise<boolean> {
  return window.api.plugins.setSecret(pluginKey, name, value).then(
    () => {
      toast.success(
        translate(
          'auto.components.settings.PluginSettingsRow.secretSaved',
          'Saved. The service is restarting with the new value.'
        )
      )
      return true
    },
    (error: unknown) => {
      toast.error(error instanceof Error ? error.message : String(error))
      return false
    }
  )
}

function SecretOverrideRow({
  pluginKey,
  name
}: {
  pluginKey: string
  name: string
}): React.JSX.Element {
  const [value, setValue] = useState('')
  const [saving, setSaving] = useState(false)
  return (
    <form
      className="flex items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault()
        if (!value || saving) {
          return
        }
        setSaving(true)
        void saveSecret(pluginKey, name, value).then((saved) => {
          setSaving(false)
          if (saved) {
            setValue('')
          }
        })
      }}
    >
      <Input
        type="password"
        autoComplete="off"
        value={value}
        onChange={(event) => setValue(event.target.value)}

        placeholder={translate(
          'auto.components.settings.PluginSettingsRow.secretPlaceholder',
          "Value stored in Quirky's encrypted secrets"
        )}
        aria-label={translate(
          'auto.components.settings.PluginSettingsRow.secretFor',
          'Secret value for {{value0}}',
          { value0: name }
        )}
      />
      <Button type="submit" variant="outline" size="xs" disabled={!value || saving}>
        {translate('auto.components.settings.PluginSettingsRow.saveRestart', 'Save & restart')}
      </Button>
    </form>
  )
}

function AddSecretName({
  pluginKey,
  patterns
}: {
  pluginKey: string
  patterns: string[]
}): React.JSX.Element {
  const [name, setName] = useState('')
  const [value, setValue] = useState('')
  const [saving, setSaving] = useState(false)
  const allowed = name.length > 0 && matchServiceEnvNames(patterns, { [name]: '' }).length > 0
  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault()
        if (!allowed || !value || saving) {
          return
        }
        setSaving(true)
        void saveSecret(pluginKey, name, value).then((saved) => {
          setSaving(false)
          if (saved) {
            setName('')
            setValue('')
          }
        })
      }}
    >
      <Input
        value={name}
        onChange={(event) => setName(event.target.value.trim())}
        className="w-48"
        placeholder={translate(
          'auto.components.settings.PluginSettingsRow.addNamePlaceholder',
          'Add a name, e.g. HUB_TOKEN'
        )}
        aria-invalid={name.length > 0 && !allowed}
        aria-label={translate(
          'auto.components.settings.PluginSettingsRow.addNameLabel',
          'Environment variable name'
        )}
      />
      <Input
        type="password"
        autoComplete="off"
        value={value}
        onChange={(event) => setValue(event.target.value)}
        className="min-w-40 flex-1"
        placeholder={translate(
          'auto.components.settings.PluginSettingsRow.secretPlaceholder',
          "Value stored in Quirky's encrypted secrets"
        )}
        aria-label={translate(
          'auto.components.settings.PluginSettingsRow.addNameValue',
          'Secret value'
        )}
      />
      <Button type="submit" variant="outline" size="xs" disabled={!allowed || !value || saving}>
        {translate('auto.components.settings.PluginSettingsRow.saveRestart', 'Save & restart')}
      </Button>
    </form>
  )
}

function ServiceEnvSection({
  pluginKey,
  services
}: {
  pluginKey: string
  services: PluginHostService[]
}): React.JSX.Element | null {
  const [overriding, setOverriding] = useState(false)
  const withEnv = services.filter((service) => service.env.length > 0)
  if (withEnv.length === 0) {
    return null
  }
  const patterns = [...new Set(withEnv.flatMap((service) => service.env.map((e) => e.pattern)))]
  return (
    <div className="mt-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[11px] font-semibold uppercase tracking-[0.05em] text-muted-foreground">
          {translate('auto.components.settings.PluginSettingsRow.environment', 'Environment')}
        </p>
        <Button variant="ghost" size="xs" onClick={() => setOverriding((open) => !open)}>
          {overriding
            ? translate('auto.components.settings.PluginSettingsRow.doneOverriding', 'Done')
            : translate(
                'auto.components.settings.PluginSettingsRow.overrideWithSecret',
                'Override with a secret'
              )}
        </Button>
      </div>
      {withEnv.map((service) => (
        <div key={service.id}>
          {withEnv.length > 1 ? (
            <p className="font-mono text-[11px] text-muted-foreground">{service.id}</p>
          ) : null}
          <PluginServiceEnvList
            env={service.env}
            variant="sources"
            renderRowAction={
              overriding
                ? (entry) => <SecretOverrideRow pluginKey={pluginKey} name={entry.name} />
                : undefined
            }
          />
        </div>
      ))}
      {overriding ? <AddSecretName pluginKey={pluginKey} patterns={patterns} /> : null}
    </div>
  )
}

function restartService(pluginKey: string, serviceId: string): void {
  window.api.plugins.restartService(pluginKey, serviceId).catch((error: unknown) => {
    toast.error(error instanceof Error ? error.message : String(error))
  })
}

function PluginLogs({ pluginKey, state }: { pluginKey: string; state?: PluginLogsState }) {
  return (
    <div className="mt-3 overflow-hidden rounded-md border border-border bg-muted/40">
      {state?.loading ? (
        <div className="flex items-center gap-2 p-3 text-xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" />
          {translate('auto.components.settings.PluginSettingsRow.loadingLogs', 'Loading logs…')}
        </div>
      ) : state?.error ? (
        <p className="p-3 text-xs text-destructive">{state.error}</p>
      ) : (
        <>
          <pre
            tabIndex={0}
            className="max-h-44 overflow-auto p-3 font-mono text-[11px] leading-5 scrollbar-sleek"
          >
            {state?.lines?.length
              ? state.lines
                  .map(
                    (entry) =>
                      `${new Date(entry.ts).toLocaleTimeString()} ${entry.level.padEnd(5)} ${entry.line}`
                  )
                  .join('\n')
              : translate(
                  'auto.components.settings.PluginSettingsRow.noLogs',
                  'No log lines recorded.'
                )}
          </pre>
          <div className="flex flex-wrap justify-between gap-2 border-t border-border/50 px-3 py-1.5 text-[11px] text-muted-foreground">
            <span>
              {translate(
                'auto.components.settings.PluginSettingsRow.logCount',
                'Last {{value0}} of up to 200 retained lines',
                { value0: state?.lines?.length ?? 0 }
              )}
            </span>
            <span className="font-mono">{pluginKey}</span>
          </div>
        </>
      )}
    </div>
  )
}

export function PluginSettingsRow({
  plugin,
  busy,
  logsOpen,
  logsState,
  onReview,
  onToggleEnabled,
  onToggleLogs,
  onRollbackRequest,
  onRemoveRequest
}: PluginSettingsRowProps): React.JSX.Element {
  const status = statusPresentation(plugin)
  const services = useLiveServices(plugin)
  const runningSince = useRunningSince(services)
  const showServices =
    plugin.status === 'running' ||
    plugin.status === 'restarting' ||
    plugin.status === 'idle' ||
    plugin.status === 'errored'
  const needsReview = plugin.needsReconsent || plugin.status === 'pending'
  const enabled =
    plugin.status === 'running' ||
    plugin.status === 'restarting' ||
    plugin.status === 'idle' ||
    plugin.status === 'errored'
  const switchDisabled = busy || needsReview || plugin.status === 'invalid'

  // Why: the wide primary action ("Review & enable") renders on its own footer
  // row so it never wraps the compact toggle + overflow cluster to an
  // inconsistent position between card types.
  const reviewAction = needsReview ? (
    <Button
      variant="secondary"
      size="sm"
      disabled={busy}
      onClick={() => onReview(plugin.pluginKey)}
    >
      {translate('auto.components.settings.PluginSettingsRow.reviewAndEnable', 'Review & enable')}
    </Button>
  ) : null
  const footerAction = reviewAction

  return (
    <article
      className="flex min-h-36 flex-col rounded-xl border border-border/80 bg-card p-4 text-card-foreground shadow-xs"
      data-plugin-key={plugin.pluginKey}
    >
      <div className="flex items-start gap-3">
        <PluginCatalogAvatar name={plugin.name} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <h4 className="text-sm font-semibold">{plugin.name}</h4>
            {plugin.official ? (
              <BadgeCheck
                className="size-4 shrink-0 text-muted-foreground"
                role="img"
                aria-label={translate(
                  'auto.components.settings.PluginSettingsRow.official',
                  'Official'
                )}
              />
            ) : null}
            {plugin.isDev ? (
              <Badge variant="outline" className="text-[10px] text-muted-foreground">
                {translate('auto.components.settings.PluginSettingsRow.dev', 'Dev')}
              </Badge>
            ) : null}
            {plugin.bundled ? (
              <Badge variant="secondary">
                {translate('auto.components.settings.PluginSettingsRow.bundled', 'Bundled')}
              </Badge>
            ) : null}
            <span
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium',
                status.className
              )}
            >
              <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />
              {status.label}
            </span>
            {showServices ? (
              <ServiceStatusBadge services={services} runningSince={runningSince} />
            ) : null}
            {busy ? <Loader2 className="size-3.5 animate-spin text-muted-foreground" /> : null}
          </div>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">
            {plugin.publisher ? `${plugin.publisher} · ` : null}v{plugin.version}
          </p>
          <p className="mt-3 line-clamp-2 min-h-10 text-sm leading-5 text-muted-foreground">
            {plugin.description ??
              translate(
                'auto.components.settings.PluginSettingsRow.noDescription',
                'No description provided.'
              )}
          </p>
          {showServices ? (
            <ServiceEnvSection pluginKey={plugin.pluginKey} services={services} />
          ) : null}
          {plugin.error ? (
            <p className="mt-1.5 flex items-start gap-1.5 text-xs leading-5 text-destructive">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <span>
                {plugin.status === 'invalid'
                  ? invalidPluginErrorMessage(plugin.error)
                  : translate(
                      'auto.components.settings.PluginSettingsRow.runtimeError',
                      'The plugin stopped after an activation or worker error.'
                    )}
                {plugin.restarts > 0
                  ? translate(
                      'auto.components.settings.PluginSettingsRow.restartCount',
                      ' · {{value0}} restarts',
                      { value0: plugin.restarts }
                    )
                  : null}
              </span>
            </p>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                disabled={busy}
                aria-label={translate(
                  'auto.components.settings.PluginSettingsRow.moreActions',
                  'More actions for {{value0}}',
                  { value0: plugin.name }
                )}
              >
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => onToggleLogs(plugin.pluginKey)}>
                <FileText />
                {logsOpen
                  ? translate('auto.components.settings.PluginSettingsRow.hideLogs', 'Hide logs')
                  : translate('auto.components.settings.PluginSettingsRow.viewLogs', 'View logs')}
              </DropdownMenuItem>
              {showServices
                ? services.map((service) => (
                    <DropdownMenuItem
                      key={service.id}
                      onSelect={() => restartService(plugin.pluginKey, service.id)}
                    >
                      <RefreshCw />
                      {services.length > 1
                        ? translate(
                            'auto.components.settings.PluginSettingsRow.restartNamedService',
                            'Restart {{value0}}',
                            { value0: service.id }
                          )
                        : translate(
                            'auto.components.settings.PluginSettingsRow.restartService',
                            'Restart service'
                          )}
                    </DropdownMenuItem>
                  ))
                : null}
              {plugin.source?.kind === 'marketplace' ? (
                <DropdownMenuItem onSelect={() => onRollbackRequest(plugin.pluginKey)}>
                  <RotateCcw />
                  {translate('auto.components.settings.PluginSettingsRow.rollback', 'Roll back')}
                </DropdownMenuItem>
              ) : null}
              {!plugin.isDev && !plugin.bundled ? (
                <DropdownMenuItem
                  variant="destructive"
                  onSelect={() => onRemoveRequest(plugin.pluginKey)}
                >
                  <Trash2 />
                  {translate('auto.components.settings.PluginSettingsRow.remove', 'Remove')}
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
          <SettingsSwitch
            checked={enabled && !needsReview}
            disabled={switchDisabled}
            onChange={() => onToggleEnabled(plugin)}
            ariaLabel={
              enabled && !needsReview
                ? translate(
                    'auto.components.settings.PluginSettingsRow.disableLabel',
                    'Disable {{value0}}',
                    { value0: plugin.name }
                  )
                : translate(
                    'auto.components.settings.PluginSettingsRow.enableLabel',
                    'Enable {{value0}}',
                    { value0: plugin.name }
                  )
            }
          />
        </div>
      </div>
      {footerAction ? (
        <div className="mt-auto flex flex-wrap items-center justify-end gap-2 pt-3">
          {footerAction}
        </div>
      ) : null}
      {logsOpen ? <PluginLogs pluginKey={plugin.pluginKey} state={logsState} /> : null}
    </article>
  )
}
