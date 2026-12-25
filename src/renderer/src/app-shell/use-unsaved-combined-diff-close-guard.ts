import { useEffect } from 'react'
import { useConfirmationDialog } from '@/components/confirmation-dialog-context'
import { listCombinedDiffDrafts } from '@/components/editor/combined-diff/remember-view/combined-diff-view-cache'
import { registerWindowCloseGuard } from '@/components/window-close-request-coordinator'
import { translate } from '@/i18n/i18n'
import { isIntentionalAppRestartInProgress } from '@/lib/updater-beforeunload'

/** Asks before a quit drops View all changes edits, which outlive their tab and never mark it dirty. */
export function useUnsavedCombinedDiffCloseGuard(): void {
  const confirm = useConfirmationDialog()
  useEffect(
    () =>
      registerWindowCloseGuard(() => {
        // Two views can hold edits to the same file.
        const filePaths = [...new Set(listCombinedDiffDrafts().map((draft) => draft.filePath))]
        if (isIntentionalAppRestartInProgress() || filePaths.length === 0) {
          return true
        }
        const description = translate(
          'components.editor.unsavedCombinedDiff.closeDescription',
          'These files have unsaved edits in View all changes. Closing the window discards them.'
        )
        return confirm({
          title: translate(
            'components.editor.unsavedCombinedDiff.closeTitle',
            'Close without saving?'
          ),
          description: `${description}\n\n${filePaths.join('\n')}`,
          descriptionClassName: 'max-h-[50vh] overflow-y-auto [overflow-wrap:anywhere]',
          confirmLabel: translate(
            'components.editor.unsavedCombinedDiff.discardEdits',
            'Discard edits'
          ),
          confirmVariant: 'destructive',
          cancelVariant: 'ghost'
        })
      }),
    [confirm]
  )
}
