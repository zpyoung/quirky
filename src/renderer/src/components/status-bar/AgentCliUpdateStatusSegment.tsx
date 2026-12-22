import { useEffect, useState } from 'react'
import { AlertCircle, Download, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { translate } from '@/i18n/i18n'
import {
  refreshAgentCliUpdateGroups,
  updateAgentCliOnHost,
  useAgentCliUpdateGroups,
  type AgentCliUpdateGroup
} from '@/runtime/agent-cli-update-state'
import type { AgentCliUpdate, AgentCliUpdateRunResult } from '../../../../shared/agent-cli-update'
import { TUI_AGENT_DISPLAY_NAMES } from '../../../../shared/tui-agent-display-names'

function failureLabel(reason: Extract<AgentCliUpdateRunResult, { ok: false }>['reason']): string {
  switch (reason) {
    case 'timed_out':
      return translate('agentCliUpdate.timedOut', 'The updater did not finish in time.')
    case 'busy':
      return translate('agentCliUpdate.busy', 'Another CLI is updating on this host.')
    case 'not_available':
      return translate(
        'agentCliUpdate.unavailable',
        'This CLI can no longer update here. Check its install.'
      )
    case 'unverified':
      return translate(
        'agentCliUpdate.unverified',
        'Could not verify the installed version after the update.'
      )
    case 'failed':
      return translate('agentCliUpdate.failed', 'The CLI update could not finish.')
  }
}

async function runUpdate(
  group: AgentCliUpdateGroup,
  row: AgentCliUpdate,
  onUpdated?: () => void
): Promise<void> {
  const result = await updateAgentCliOnHost(group.key, row.agent)
  if (!result) {
    return
  }
  const agent = TUI_AGENT_DISPLAY_NAMES[row.agent]
  const host = group.name ?? translate('agentCliUpdate.thisComputer', 'This computer')
  if (result.ok) {
    toast.dismiss(`agent-cli-update:${group.key}:${row.agent}`)
    toast.success(
      result.verification === 'version_changed'
        ? translate('agentCliUpdate.updatedVersion', '{{agent}} updated on {{host}}', {
            agent,
            host
          })
        : translate('agentCliUpdate.updated', '{{agent}} is up to date on {{host}}', {
            agent,
            host
          })
    )
    onUpdated?.()
    return
  }
  const canRetry = result.reason !== 'not_available'
  toast.error(
    translate('agentCliUpdate.failedOnHost', '{{agent}} update did not finish on {{host}}', {
      agent,
      host
    }),
    {
      id: `agent-cli-update:${group.key}:${row.agent}`,
      // Keep Retry clear of the status-bar popover in the lower corner.
      position: 'top-right',
      description: failureLabel(result.reason),
      // the offer to retry must not expire before it can be taken
      duration: canRetry ? Infinity : undefined,
      action: canRetry
        ? {
            label: translate('agentCliUpdate.retry', 'Retry'),
            onClick: () => void runUpdate(group, row, onUpdated)
          }
        : undefined
    }
  )
}

export function AgentCliUpdateRow({
  group,
  row,
  onUpdated
}: {
  group: AgentCliUpdateGroup
  row: AgentCliUpdate
  onUpdated?: () => void
}): React.JSX.Element {
  const name = TUI_AGENT_DISPLAY_NAMES[row.agent]
  const failure = group.failures[row.agent]
  const updating = group.updating === row.agent
  const { action } = row
  return (
    <li className="space-y-1 py-2">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{name}</p>
          <p className="text-xs tabular-nums text-muted-foreground">
            {row.installedVersion} → {row.latestVersion}
          </p>
        </div>
        {action.kind === 'update' ? (
          <Button
            size="xs"
            className="w-20"
            disabled={!group.online || group.updating !== null}
            onClick={() => void runUpdate(group, row, onUpdated)}
          >
            {updating
              ? translate('agentCliUpdate.running', 'Updating…')
              : failure
                ? translate('agentCliUpdate.retry', 'Retry')
                : translate('agentCliUpdate.update', 'Update')}
          </Button>
        ) : action.kind === 'instructions' ? (
          <Button
            size="xs"
            variant="outline"
            onClick={() => void window.api.shell.openUrl(action.url)}
          >
            {translate('agentCliUpdate.instructions', 'Instructions')}
          </Button>
        ) : null}
      </div>
      {action.kind === 'command' ? (
        <div className="flex items-center justify-between gap-2">
          <code className="min-w-0 break-all text-xs">{action.command}</code>
          <Button
            size="xs"
            variant="outline"
            onClick={() => {
              void window.api.ui.writeClipboardText(action.command).catch(() => {
                toast.error(
                  translate('agentCliUpdate.copyFailed', 'Could not copy the update command.')
                )
              })
            }}
          >
            {translate('agentCliUpdate.copy', 'Copy')}
          </Button>
        </div>
      ) : null}
      {failure ? (
        <details className="text-xs text-destructive">
          <summary>{failureLabel(failure.reason)}</summary>
          {failure.output ? (
            <pre className="scrollbar-sleek mt-1 max-h-24 overflow-auto whitespace-pre-wrap break-all font-mono text-muted-foreground">
              {failure.output}
            </pre>
          ) : null}
        </details>
      ) : null}
    </li>
  )
}

export function AgentCliUpdateStatusSegment({
  iconOnly
}: {
  iconOnly: boolean
}): React.JSX.Element | null {
  const groups = useAgentCliUpdateGroups()
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!open) {
      return
    }
    refreshAgentCliUpdateGroups(true)
    const timer = window.setInterval(refreshAgentCliUpdateGroups, 10_000)
    return () => window.clearInterval(timer)
  }, [open])

  if (groups.length === 0 && !open) {
    return null
  }
  const running = groups.some((group) => group.updating !== null)
  const failed = groups.some((group) => Object.keys(group.failures).length > 0)
  const title = translate('agentCliUpdate.title', 'Agent CLI updates')
  const label = running ? translate('agentCliUpdate.updating', 'Updating agent CLIs') : title
  const Icon = running ? Loader2 : failed ? AlertCircle : Download

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" size={iconOnly ? 'icon-xs' : 'xs'} aria-label={label}>
          <Icon className={running ? 'size-3 motion-safe:animate-spin' : 'size-3'} />
          {!iconOnly ? <span className="text-2xs">{label}</span> : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="end"
        sideOffset={6}
        className="w-80 p-3"
        aria-label={title}
        wheelScroll
      >
        <h2 className="mb-2 text-sm font-semibold">{title}</h2>
        <div className="scrollbar-sleek max-h-80 divide-y divide-border overflow-y-auto">
          {groups.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {translate('agentCliUpdate.none', 'No agent CLI updates available.')}
            </p>
          ) : (
            groups.map((group) => (
              <section key={group.key} className="py-1">
                <h3 className="text-2xs font-semibold text-muted-foreground">
                  {group.name ?? translate('agentCliUpdate.thisComputer', 'This computer')}
                  {!group.online ? (
                    <span> · {translate('agentCliUpdate.offline', 'Offline')}</span>
                  ) : null}
                </h3>
                <ul className="divide-y divide-border">
                  {group.updates.map((row) => (
                    <AgentCliUpdateRow key={row.agent} group={group} row={row} />
                  ))}
                </ul>
                {group.updating && !group.updates.some(({ agent }) => agent === group.updating) ? (
                  <p className="py-2 text-xs text-muted-foreground">
                    {translate('agentCliUpdate.updatingAgent', 'Updating {{agent}}…', {
                      agent: TUI_AGENT_DISPLAY_NAMES[group.updating]
                    })}
                  </p>
                ) : null}
              </section>
            ))
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}
