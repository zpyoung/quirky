import { Trash2 } from 'lucide-react'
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

export function ClearNotesDialog({
  open,
  description,
  count,
  isClearing,
  onDismiss,
  onConfirm
}: {
  open: boolean
  description: string
  count: number
  isClearing: boolean
  onDismiss: () => void
  onConfirm: () => void
}): React.JSX.Element {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !isClearing) {
          onDismiss()
        }
      }}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="text-sm">
            {translate('auto.components.right.sidebar.SourceControl.574d2f4413', 'Clear Notes')}
          </DialogTitle>
          <DialogDescription className="text-xs">{description}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onDismiss} disabled={isClearing}>
            {translate('auto.components.right.sidebar.SourceControl.05bb8f4a48', 'Cancel')}
          </Button>
          <Button
            type="button"
            variant="destructive"
            onClick={onConfirm}
            disabled={isClearing || count === 0}
          >
            <Trash2 className="size-4" />
            {translate('auto.components.right.sidebar.SourceControl.574d2f4413', 'Clear Notes')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
