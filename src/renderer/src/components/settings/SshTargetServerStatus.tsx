import type { SshConnectionState, SshTarget } from '../../../../shared/ssh-types'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import { DropdownMenuItem, DropdownMenuSeparator } from '../ui/dropdown-menu'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../ui/dialog'
import { sshHostServerStatusLine } from '@/ssh/ssh-host-server-status-copy'
import { SshHostNodeMirrorAction } from './SshHostNodeMirrorAction'
import { OpenPlainSshTerminalButton } from '../plain-ssh-terminal/OpenPlainSshTerminalButton'
import { canRestartSshHostServer, SshHostRestartServerDialog } from './SshHostRestartServerAction'
import { canRecoverSshHostServer, SshHostRecoverServerDialog } from './SshHostRecoverServerAction'
import { Button } from '../ui/button'

export type SshTargetServerDialog = 'details' | 'restart' | 'recover'

/** Whether Quirky on this SSH host serves it, and why not when it doesn't. */
export function SshTargetServerStatusLine({
  target,
  state,
  onOpenDialog
}: {
  target: SshTarget
  state: SshConnectionState | undefined
  onOpenDialog?: (dialog: SshTargetServerDialog) => void
}): React.JSX.Element | null {
  const line = sshHostServerStatusLine(target, state)
  if (!line) {
    return null
  }
  return (
    <div className="mt-0.5 flex flex-wrap items-center gap-2">
      <p
        className={cn(
          'text-xs',
          line.tone === 'muted' && 'text-muted-foreground',
          line.tone === 'warning' && 'text-status-warning',
          line.tone === 'destructive' && 'text-destructive'
        )}
      >
        {line.text}
      </p>
      {line.hint ? <p className="px-1 text-xs text-muted-foreground">{line.hint}</p> : null}
      {/* Why inline, not in the menu: it is the way out of this failure. */}
      <SshHostNodeMirrorAction targetId={target.id} status={state?.managedServer} />
      <OpenPlainSshTerminalButton
        targetId={target.id}
        targetLabel={target.label}
        status={state?.managedServer}
      />
      {onOpenDialog && canRecoverSshHostServer(state?.managedServer) ? (
        <Button type="button" size="xs" variant="outline" onClick={() => onOpenDialog('recover')}>
          {translate('auto.components.settings.recoverServer.action', 'Recover server…')}
        </Button>
      ) : null}
    </div>
  )
}

/** The managed-server actions this host offers right now, as row-menu entries. */
export function SshTargetServerMenuItems({
  target,
  state,
  onOpenDialog
}: {
  target: SshTarget
  state: SshConnectionState | undefined
  onOpenDialog: (dialog: SshTargetServerDialog) => void
}): React.JSX.Element | null {
  const status = state?.managedServer
  const hasDetail = Boolean(sshHostServerStatusLine(target, state)?.detail)
  const canRestart = canRestartSshHostServer(status)
  const canRecover = canRecoverSshHostServer(status)
  if (!hasDetail && !canRestart && !canRecover) {
    return null
  }
  return (
    <>
      <DropdownMenuSeparator />
      {canRestart ? (
        <DropdownMenuItem onSelect={() => onOpenDialog('restart')}>
          {translate('auto.components.settings.restartServer.action', 'Restart Quirky’s server…')}
        </DropdownMenuItem>
      ) : null}
      {canRecover ? (
        <DropdownMenuItem onSelect={() => onOpenDialog('recover')}>
          {translate('auto.components.settings.recoverServer.action', 'Recover server…')}
        </DropdownMenuItem>
      ) : null}
      {hasDetail ? (
        <DropdownMenuItem onSelect={() => onOpenDialog('details')}>
          {translate('auto.components.settings.sshHostServer.failureDetails', 'Details')}
        </DropdownMenuItem>
      ) : null}
    </>
  )
}

/** Lives outside the row menu so a dialog outlasts the menu that opened it. */
export function SshTargetServerDialogs({
  target,
  state,
  dialog,
  onDialogChange,
  onChanged
}: {
  target: SshTarget
  state: SshConnectionState | undefined
  dialog: SshTargetServerDialog | null
  onDialogChange: (dialog: SshTargetServerDialog | null) => void
  onChanged: () => void
}): React.JSX.Element {
  const status = state?.managedServer
  const detail = sshHostServerStatusLine(target, state)?.detail
  const openChange =
    (which: SshTargetServerDialog) =>
    (open: boolean): void =>
      onDialogChange(open ? which : null)
  return (
    <>
      <SshHostRestartServerDialog
        status={status}
        open={dialog === 'restart'}
        onOpenChange={openChange('restart')}
        onChanged={onChanged}
      />
      <SshHostRecoverServerDialog
        status={status}
        open={dialog === 'recover'}
        onOpenChange={openChange('recover')}
        onChanged={onChanged}
      />
      <Dialog open={dialog === 'details' && Boolean(detail)} onOpenChange={openChange('details')}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>
              {translate('auto.components.settings.sshHostServer.failureDetails', 'Details')}
            </DialogTitle>
          </DialogHeader>
          <pre className="scrollbar-sleek max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-background px-3 py-2 font-mono text-[11px] leading-relaxed text-muted-foreground">
            {detail}
          </pre>
        </DialogContent>
      </Dialog>
    </>
  )
}
