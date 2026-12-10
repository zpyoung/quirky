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
import type { LocalArtifact } from '../../../../shared/local-artifacts'

export function ArtifactTrashDialog({
  batch,
  open,
  onClose,
  onRestoreFocus,
  onConfirm
}: {
  batch: readonly LocalArtifact[]
  open: boolean
  onClose: () => void
  onRestoreFocus: () => void
  onConfirm: (batch: readonly LocalArtifact[]) => void
}): React.JSX.Element {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          onClose()
        }
      }}
    >
      <DialogContent
        surface="security"
        showCloseButton={false}
        size="compact"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          if (document.activeElement === document.body) {
            onRestoreFocus()
          }
        }}
        onInteractOutside={(event) => event.preventDefault()}
        onKeyDown={(event) => {
          if (event.repeat && (event.key === 'Enter' || event.key === ' ')) {
            event.preventDefault()
          }
        }}
      >
        <DialogHeader>
          <DialogTitle size="compact">
            {translate('auto.components.artifacts.confirmTitle', 'Delete selected artifacts?')}
          </DialogTitle>
          <DialogDescription size="compact">
            {batch.length === 1
              ? translate(
                  'auto.components.artifacts.confirmOne',
                  '“{{name}}” will be moved to Trash. A bundled artifact includes its supporting files.',
                  { name: batch[0].name }
                )
              : translate(
                  'auto.components.artifacts.confirmMany',
                  '{{count}} artifacts will be moved to Trash. Bundled artifacts include their supporting files.',
                  { count: batch.length }
                )}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" size="sm" variant="ghost" onClick={onClose}>
            {translate('auto.components.artifacts.cancel', 'Cancel')}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="destructive"
            onClick={(event) => {
              if (open && event.detail <= 1) {
                onConfirm(batch)
              }
            }}
          >
            {translate('auto.components.artifacts.delete', 'Delete')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
