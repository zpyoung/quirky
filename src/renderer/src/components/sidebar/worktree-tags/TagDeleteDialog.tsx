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
import { KEEP_LIST_SELECTION_ATTRIBUTE } from '@/hooks/use-list-multi-selection'
import { translate } from '@/i18n/i18n'

type TagDeleteDialogProps = {
  /** The tag awaiting confirmation; null keeps the dialog closed. */
  name: string | null
  onCancel: () => void
  onConfirm: (name: string) => void
}

/** Confirms deleting a tag, which strips it from every workspace, project and group on every connected host. */
export function TagDeleteDialog({
  name,
  onCancel,
  onConfirm
}: TagDeleteDialogProps): React.JSX.Element {
  return (
    <Dialog open={name !== null} onOpenChange={(open) => (open ? undefined : onCancel())}>
      <DialogContent className="max-w-sm" {...KEEP_LIST_SELECTION_ATTRIBUTE}>
        <DialogHeader>
          <DialogTitle>
            {translate('auto.components.sidebar.TagDeleteDialog.title', 'Delete “{{name}}”?', {
              name: name ?? ''
            })}
          </DialogTitle>
          <DialogDescription>
            {translate(
              'auto.components.sidebar.TagDeleteDialog.description',
              'This removes the tag from every workspace, project and group on every connected host. A host that is offline loses it when it reconnects. This can’t be undone.'
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onCancel}>
            {translate('auto.components.sidebar.TagDeleteDialog.cancel', 'Cancel')}
          </Button>
          <Button
            type="button"
            variant="destructive"
            onClick={() => name !== null && onConfirm(name)}
          >
            {translate('auto.components.sidebar.TagDeleteDialog.confirm', 'Delete tag')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
