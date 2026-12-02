import React, { useCallback, useId, useState } from 'react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { translate } from '@/i18n/i18n'
import { SAVED_VIEW_NAME_MAX } from '../../../../../shared/workspace-view/workspace-view-ui'

type SaveViewDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSave: (name: string, starred: boolean) => void
}

/** Names the filter, grouping and sort the window is showing and saves them as a view. */
export function SaveViewDialog({
  open,
  onOpenChange,
  onSave
}: SaveViewDialogProps): React.JSX.Element {
  const nameId = useId()
  const starId = useId()
  const [name, setName] = useState('')
  const [starred, setStarred] = useState(true)
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setName('')
      setStarred(true)
    }
  }
  const trimmed = name.trim()

  const submit = useCallback(
    (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault()
      if (trimmed) {
        onSave(trimmed, starred)
        onOpenChange(false)
      }
    },
    [onOpenChange, onSave, starred, trimmed]
  )

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm sm:max-w-sm" data-save-view-dialog="">
        <DialogHeader>
          <DialogTitle>
            {translate('auto.components.sidebar.SaveViewDialog.title', 'Save view')}
          </DialogTitle>
          <DialogDescription>
            {translate(
              'auto.components.sidebar.SaveViewDialog.description',
              'Saves the filters, grouping and sort showing now. Card layout stays as it is.'
            )}
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={submit}>
          <div className="space-y-1">
            <Label htmlFor={nameId}>
              {translate('auto.components.sidebar.SaveViewDialog.name', 'View name')}
            </Label>
            <Input
              id={nameId}
              value={name}
              maxLength={SAVED_VIEW_NAME_MAX}
              onChange={(event) => setName(event.target.value)}
              autoFocus
            />
          </div>
          <div className="flex items-center gap-2">
            <Checkbox
              id={starId}
              checked={starred}
              onCheckedChange={(next) => setStarred(next === true)}
            />
            <Label htmlFor={starId}>
              {translate('auto.components.sidebar.SaveViewDialog.showAsTab', 'Show as a tab')}
            </Label>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
              {translate('auto.components.sidebar.SaveViewDialog.cancel', 'Cancel')}
            </Button>
            <Button type="submit" size="sm" disabled={!trimmed}>
              {translate('auto.components.sidebar.SaveViewDialog.save', 'Save view')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
