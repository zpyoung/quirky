import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { PluginHostListEntry } from '../../../../preload/api-types'
import { matchServiceEnvNames } from '../../../../shared/plugins/plugin-service-manifest'
import { PluginServiceEnvList, type PluginHostService } from './PluginServiceEnvList'
import { Input } from '../ui/input'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import { Button } from '../ui/button'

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
export function useLiveServices(plugin: PluginHostListEntry): PluginHostService[] {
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
export function useRunningSince(services: PluginHostService[]): Map<string, number> {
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

export function ServiceStatusBadge({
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

export function ServiceEnvSection({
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

export function restartService(pluginKey: string, serviceId: string): void {
  window.api.plugins.restartService(pluginKey, serviceId).catch((error: unknown) => {
    toast.error(error instanceof Error ? error.message : String(error))
  })
}
