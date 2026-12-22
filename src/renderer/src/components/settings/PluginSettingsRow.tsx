import { PluginSettingsSlots } from '../plugin-tab/PluginNativeSlots'
import { PluginDataPurge } from './PluginDataPurge'
import { toast } from 'sonner'
import {
  AlertTriangle,
  BadgeCheck,
  FileText,
  FolderOpen,
  Loader2,
  MoreHorizontal,
  RotateCcw,
  RefreshCw,
  Trash2
} from 'lucide-react'
import type { PluginHostListEntry, PluginHostLogLine } from '../../../../preload/api-types'
import {
  ServiceEnvSection,
  ServiceStatusBadge,
  restartService,
  useLiveServices,
  useRunningSince
} from './PluginServiceSettings'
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
import { PluginApprovalRowStatus } from './plugin-approval-row-status'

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
  onChooseProjects?: (pluginKey: string) => void
}

function statusPresentation(plugin: PluginHostListEntry): { label: string; className: string } {
  if (plugin.needsProjectGrants) {
    return {
      label: translate(
        'auto.components.settings.PluginSettingsRow.needsProjects',
        'Needs projects'
      ),
      className: 'border-foreground/20 bg-foreground/8 text-foreground'
    }
  }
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
  onRemoveRequest,
  onChooseProjects
}: PluginSettingsRowProps): React.JSX.Element {
  const manage = async (
    action: 'pause' | 'resume' | 'reload' | 'rollback' | 'unlink' | 'update' | 'untrack'
  ) => {
    try {
      const result = await window.api.plugins.manage?.({
        action,
        pluginKey: plugin.pluginKey,
        expectedGeneration: plugin.generation ?? null
      })
      if (!result || result.conflict) {
        throw new Error('stale selection')
      }
    } catch {
      toast.error(
        translate(
          'auto.components.settings.PluginSettingsRow.reloadFailed',
          'Could not change the development build. Refresh the list and try again.'
        )
      )
    }
  }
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
  const reviewAction = plugin.needsProjectGrants ? (
    onChooseProjects ? (
      <Button
        variant="secondary"
        size="sm"
        disabled={busy}
        onClick={() => onChooseProjects(plugin.pluginKey)}
      >
        {translate('auto.components.settings.PluginSettingsRow.chooseProjects', 'Choose projects')}
      </Button>
    ) : null
  ) : needsReview ? (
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
          {(plugin.isDev || plugin.pluginApi === 2) && plugin.revision ? (
            <p className="mt-1 text-xs text-muted-foreground">
              {translate(
                'auto.components.settings.PluginSettingsRow.revision',
                'Revision {{revision}}',
                { revision: plugin.revision.slice(0, 12) }
              )}
            </p>
          ) : null}
          {plugin.reloadError ? (
            <p role="alert" className="mt-1 text-xs text-destructive">
              {plugin.failedRevision?.slice(0, 12)} {plugin.reloadError}
            </p>
          ) : null}
          <p className="mt-3 line-clamp-2 min-h-10 text-sm leading-5 text-muted-foreground">
            {plugin.description ??
              translate(
                'auto.components.settings.PluginSettingsRow.noDescription',
                'No description provided.'
              )}
          </p>
          <PluginApprovalRowStatus pluginKey={plugin.pluginKey} />
          <PluginSettingsSlots plugin={plugin} />
          {plugin.projectAccess?.fixed ? (
            <p className="mt-1.5 text-xs text-muted-foreground">
              {translate(
                'auto.components.settings.PluginSettingsRow.projectsFixed',
                'Project access is fixed by this host’s environment.'
              )}
            </p>
          ) : null}
          {plugin.pluginApi === 2 && plugin.status === 'disabled' ? (
            <PluginDataPurge plugin={plugin} />
          ) : null}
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
              {plugin.isDev && plugin.paused !== undefined && plugin.generation ? (
                <>
                  <DropdownMenuItem onSelect={() => void manage('reload')}>
                    <RefreshCw />
                    {translate('auto.components.settings.PluginSettingsRow.reload', 'Reload')}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() => void manage(plugin.paused ? 'resume' : 'pause')}
                  >
                    {plugin.paused
                      ? translate(
                          'auto.components.settings.PluginSettingsRow.resume',
                          'Resume watching'
                        )
                      : translate(
                          'auto.components.settings.PluginSettingsRow.pause',
                          'Pause watching'
                        )}
                  </DropdownMenuItem>
                  {plugin.previousRevision ? (
                    <DropdownMenuItem onSelect={() => void manage('rollback')}>
                      <RotateCcw />
                      {translate(
                        'auto.components.settings.PluginSettingsRow.rollbackBuild',
                        'Roll back to {{revision}} and pause',
                        { revision: plugin.previousRevision.slice(0, 12) }
                      )}
                    </DropdownMenuItem>
                  ) : null}
                  <DropdownMenuItem onSelect={() => void manage('unlink')}>
                    {translate(
                      'auto.components.settings.PluginSettingsRow.unlink',
                      'Unlink folder'
                    )}
                  </DropdownMenuItem>
                </>
              ) : null}
              {onChooseProjects &&
              plugin.projectAccess &&
              !plugin.projectAccess.fixed &&
              !plugin.needsProjectGrants ? (
                <DropdownMenuItem onSelect={() => onChooseProjects(plugin.pluginKey)}>
                  <FolderOpen />
                  {translate(
                    'auto.components.settings.PluginSettingsRow.changeProjects',
                    'Change projects'
                  )}
                </DropdownMenuItem>
              ) : null}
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
              {plugin.pluginApi === 2 &&
              !plugin.isDev &&
              !plugin.bundled &&
              plugin.source?.kind !== 'marketplace' &&
              plugin.generation ? (
                <DropdownMenuItem onSelect={() => void manage('rollback')}>
                  <RotateCcw />
                  {translate('auto.components.settings.PluginSettingsRow.rollback', 'Roll back')}
                </DropdownMenuItem>
              ) : null}
              {plugin.tracking && plugin.generation ? (
                <>
                  <DropdownMenuItem onSelect={() => void manage('update')}>
                    <RefreshCw />
                    {translate(
                      'auto.components.settings.PluginInstallDialog.update',
                      'Update signed release'
                    )}
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => void manage('untrack')}>
                    {translate(
                      'auto.components.settings.PluginInstallDialog.untrack',
                      'Stop tracking'
                    )}
                  </DropdownMenuItem>
                </>
              ) : null}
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
