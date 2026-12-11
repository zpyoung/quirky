import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { RemovedEditorDraft } from '@/store/slices/worktrees/teardown/removed-workspace-unsaved-files'
import { reopenRemovedEditorDrafts } from './stranded-editor-draft-recovery'

export function showClosedUnsavedFilesToast(
  drafts: RemovedEditorDraft[],
  release: () => void
): void {
  let pending: RemovedEditorDraft[] | null = drafts
  let reopening = false
  const dismiss = (): void => {
    if (!pending) {
      return
    }
    pending = null
    release()
  }
  const toastId = toast.warning(
    translate(
      'components.workspace.delete.unsavedEdits.closedToast',
      'A removed workspace had unsaved edits'
    ),
    {
      duration: Number.POSITIVE_INFINITY,
      closeButton: true,
      action: {
        label: translate(
          'components.workspace.delete.unsavedEdits.reopen',
          'Reopen in current workspace'
        ),
        onClick: (event) => {
          event.preventDefault()
          if (!pending || reopening) {
            return
          }
          reopening = true
          void reopenRemovedEditorDrafts(pending).then((failed) => {
            reopening = false
            if (!pending) {
              return
            }
            if (failed.length === 0) {
              dismiss()
              toast.dismiss(toastId)
            } else {
              pending = failed
              toast.error(
                translate(
                  'components.workspace.delete.unsavedEdits.reopenFailed',
                  'Could not reopen all edits. Choose an available workspace and try again.'
                )
              )
            }
          })
        }
      },
      onDismiss: dismiss
    }
  )
}
