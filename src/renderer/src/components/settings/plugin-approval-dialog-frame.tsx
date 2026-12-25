import { AlertTriangle, Loader2 } from 'lucide-react'
import type { PluginHostListEntry } from '../../../../preload/api-types'
import type { PluginApprovalRow } from '../../../../shared/plugins/plugin-approval'
import { translate } from '@/i18n/i18n'
import { Button } from '../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../ui/dialog'
import type { PluginApprovalChoice, usePluginApprovalDecision } from './plugin-approval-decision'
import { pluginApprovalSubtitle } from './plugin-approval-presentation'

export function PluginApprovalSectionLabel({
  children
}: {
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <p className="text-[11px] font-semibold uppercase tracking-[0.05em] text-muted-foreground">
      {children}
    </p>
  )
}

export function PluginApprovalWarning({
  children
}: {
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="flex items-start gap-2 rounded-md border border-border bg-muted/50 px-3.5 py-3 text-sm leading-6">
      <AlertTriangle className="mt-1 size-4 shrink-0" />
      <span>{children}</span>
    </div>
  )
}

export function PluginApprovalProblemNotice({
  children
}: {
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      role="alert"
      className="rounded-md border border-destructive/25 bg-destructive/8 px-3.5 py-3 text-sm leading-6 text-destructive"
    >
      {children}
    </div>
  )
}

type PluginApprovalDialogFrameProps = {
  title: string
  approval: ReturnType<typeof usePluginApprovalDecision>
  plugin?: PluginHostListEntry
  declineLabel: string
  approveLabel: string
  approveBlocked: boolean
  /** What is already allowed was edited here, so it can be allowed again as edited. */
  changesAllowed?: boolean
  choice?: PluginApprovalChoice
  onClose: () => void
  children: React.ReactNode
}

function needsBaseConsent(plugin: PluginHostListEntry | undefined): boolean {
  return Boolean(plugin && (plugin.needsReconsent || plugin.status === 'pending'))
}

function changedNote(row: PluginApprovalRow): string | null {
  // Why: a different command has its own old-and-new comparison.
  return row.state === 'changed' &&
    !row.agent?.previousCommandLine &&
    !row.agent?.previousVersionCommandLine
    ? translate(
        'auto.components.settings.PluginApproval.changedNote',
        'This changed since you last decided. Review it again.'
      )
    : null
}

/** The shell the approval dialogs share. Closing it decides nothing. */
export function PluginApprovalDialogFrame({
  title,
  approval,
  plugin,
  declineLabel,
  approveLabel,
  approveBlocked,
  changesAllowed = false,
  choice,
  onClose,
  children
}: PluginApprovalDialogFrameProps): React.JSX.Element {
  const { row, gone, busy, error, decide, stopDialog } = approval
  const allowed = row.state === 'approved'
  const note = changedNote(row)
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) {
          onClose()
        }
      }}
    >
      <DialogContent
        surface="security"
        scrollable
        className="sm:max-w-xl"
        onOpenAutoFocus={(event) => {
          // Why: this can open while you type, so no decision button takes the next keypress.
          event.preventDefault()
          if (event.target instanceof HTMLElement) {
            event.target.focus()
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{pluginApprovalSubtitle(row, plugin)}</DialogDescription>
        </DialogHeader>
        {note ? <p className="text-sm leading-6">{note}</p> : null}
        {allowed ? (
          <p className="text-sm leading-6">
            {translate(
              'auto.components.settings.PluginApproval.alreadyAllowed',
              'You already allowed this.'
            )}
          </p>
        ) : null}
        {children}
        {needsBaseConsent(plugin) ? (
          <p className="text-sm leading-6 text-muted-foreground">
            {translate(
              'auto.components.settings.PluginApproval.baseConsent',
              '{{value0}} also needs to be enabled in Plugins before this takes effect.',
              { value0: row.pluginName }
            )}
          </p>
        ) : null}
        {error ? <PluginApprovalProblemNotice>{error}</PluginApprovalProblemNotice> : null}
        <DialogFooter>
          <Button
            variant="ghost"
            size="sm"
            disabled={Boolean(busy) || gone}
            onClick={() => void decide('decline')}
          >
            {busy === 'decline' ? <Loader2 className="animate-spin" /> : null}
            {declineLabel}
          </Button>
          {allowed && !changesAllowed ? (
            <Button size="sm" disabled={Boolean(busy)} onClick={onClose}>
              {translate('auto.components.settings.PluginApproval.close', 'Close')}
            </Button>
          ) : (
            <Button
              size="sm"
              disabled={Boolean(busy) || gone || approveBlocked || row.fingerprint === null}
              onClick={() => void decide('approve', choice)}
            >
              {busy === 'approve' ? <Loader2 className="animate-spin" /> : null}
              {approveLabel}
            </Button>
          )}
        </DialogFooter>
        {stopDialog}
      </DialogContent>
    </Dialog>
  )
}
