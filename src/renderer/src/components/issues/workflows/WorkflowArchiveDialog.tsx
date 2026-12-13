import React from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { translate } from '@/i18n/i18n'

type WorkflowArchiveDialogProps = {
  /** Name of the workflow to archive; null keeps the dialog closed. */
  workflowName: string | null
  busy: boolean
  error: string | null
  onConfirm: () => void
  onCancel: () => void
}

/** Confirms archiving a workflow; runs already in flight finish on the revision they started with. */
export function WorkflowArchiveDialog({
  workflowName,
  busy,
  error,
  onConfirm,
  onCancel
}: WorkflowArchiveDialogProps): React.JSX.Element {
  return (
    <Dialog open={workflowName !== null} onOpenChange={(open) => (open ? undefined : onCancel())}>
      <DialogContent size="compact">
        <DialogHeader>
          <DialogTitle size="compact">
            {translate('issues.workflows.archive.title', 'Archive {{name}}?', {
              name: workflowName ?? ''
            })}
          </DialogTitle>
          <DialogDescription size="compact">
            {translate(
              'issues.workflows.archive.body',
              'It stops matching issues and leaves the list. Runs already in flight will finish. You can restore it later; it comes back turned off.'
            )}
          </DialogDescription>
        </DialogHeader>
        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onCancel}>
            {translate('issues.workflows.archive.keep', 'Keep it')}
          </Button>
          <Button type="button" disabled={busy} onClick={onConfirm}>
            {translate('issues.workflows.archive.confirm', 'Archive')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
