import type React from 'react'
import { useMemo } from 'react'
import { Monitor } from 'lucide-react'
import type { QuirkyUninstallHostEntry } from '../../../../../shared/uninstall/quirky-uninstall-types'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { useBoundedHostRows } from '../../host-picker/use-bounded-host-rows'
import { HostListSearchField } from '../../host-picker/HostListSearchField'
import { HostListOverflowNote } from '../../host-picker/HostListOverflowNote'
import { isQuirkyUninstallProblem } from './quirky-uninstall-plan-state'
import { getQuirkyUninstallSlotKind } from './QuirkyUninstallStatus'
import { PATH_CLASS, SUB_ROW_CLASS, SubRowSlot, type RowsModel } from './QuirkyUninstallRowLayout'
import { quirkyUninstallRetryKey } from './use-quirky-uninstall'

/** Sub-rows of the hooks row: on a host, uninstall only turns that host's agent hooks off. */
export function QuirkyUninstallHostSubRows({
  model
}: {
  model: RowsModel
}): React.JSX.Element | null {
  const hosts = useMemo(() => model.plan?.hosts ?? [], [model.plan])
  const hostRows = useMemo(
    () => hosts.map((entry) => ({ id: entry.hostId, label: entry.label, entry })),
    [hosts]
  )
  // problem hosts stay in view however many hosts are configured
  const problemIds = useMemo(
    () =>
      new Set(
        hosts.filter((entry) => isQuirkyUninstallProblem(entry.state)).map((entry) => entry.hostId)
      ),
    [hosts]
  )
  const rows = useBoundedHostRows(hostRows, problemIds)
  if (hosts.length === 0) {
    return null
  }
  return (
    <>
      {rows.searchable ? <HostListSearchField value={rows.query} onChange={rows.setQuery} /> : null}
      {rows.shown.map((row) => (
        <HostSubRow key={row.id} model={model} entry={row.entry} />
      ))}
      <HostListOverflowNote hiddenCount={rows.hiddenCount} />
    </>
  )
}

function HostSubRow({
  model,
  entry
}: {
  model: RowsModel
  entry: QuirkyUninstallHostEntry
}): React.JSX.Element {
  const running =
    (model.runningStep === 'ssh-hosts' && entry.state === 'present') ||
    model.retrying.has(quirkyUninstallRetryKey('ssh-hosts', entry.hostId))
  const kind = getQuirkyUninstallSlotKind([entry.state], running)
  const canRetry = model.phase === 'done' && isQuirkyUninstallProblem(entry.state)
  const action = canRetry ? (
    <Button
      variant="outline"
      size="xs"
      onClick={() => model.retry({ step: 'ssh-hosts', only: [entry.hostId] })}
    >
      {translate('settings.uninstall.retry', 'Retry')}
    </Button>
  ) : null
  return (
    <div className={SUB_ROW_CLASS}>
      <Monitor className="size-3.5 text-muted-foreground" />
      <span className="flex min-w-0 flex-wrap items-center gap-1.5">
        <span className="min-w-0 break-words">{entry.label}</span>
        <Badge variant="hostContext">{translate('settings.uninstall.host.ssh', 'SSH')}</Badge>
      </span>
      <span className={cn(PATH_CLASS, 'font-sans')}>
        {entry.connected
          ? translate('settings.uninstall.host.connected', 'Connected')
          : canRetry
            ? translate(
                'settings.uninstall.host.notConnectedRetry',
                'Not connected. Connect this host, then Retry.'
              )
            : translate('settings.uninstall.host.notConnected', 'Not connected.')}
      </span>
      <SubRowSlot
        kind={model.phase === 'idle' ? 'blank' : kind}
        detail={entry.detail}
        action={action}
      />
    </div>
  )
}
