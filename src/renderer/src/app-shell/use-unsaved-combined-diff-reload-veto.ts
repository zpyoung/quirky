import { useEffect } from 'react'
import { toast } from 'sonner'
import { listCombinedDiffDrafts } from '@/components/editor/combined-diff/remember-view/combined-diff-view-cache'
import { isWindowCloseUnload } from '@/components/window-close-request-coordinator'
import { translate } from '@/i18n/i18n'
import { isPairedWebClientWindow } from '@/lib/desktop-window-chrome'
import { preventUnloadAndScheduleShutdownCheckpointReset } from '@/lib/shutdown-checkpoint-guard'
import { isIntentionalAppRestartInProgress } from '@/lib/updater-beforeunload'

/** Holds back a reload that would drop View all changes edits, which outlive their tab and never mark it dirty. */
export function useUnsavedCombinedDiffReloadVeto(): void {
  useEffect(() => {
    const handler = (event: BeforeUnloadEvent): void => {
      // Closing the window has its own prompts; vetoing here would trap it open.
      if (
        isIntentionalAppRestartInProgress() ||
        isWindowCloseUnload() ||
        listCombinedDiffDrafts().length === 0
      ) {
        return
      }
      preventUnloadAndScheduleShutdownCheckpointReset(event, window)
      // Browsers show their own prompt; Electron cancels silently.
      if (!isPairedWebClientWindow()) {
        toast.warning(
          translate(
            'app.reload.unsavedCombinedDiff',
            'Reload canceled: save or discard the unsaved edits in View all changes first.'
          ),
          { id: 'unsaved-combined-diff-reload' }
        )
      }
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [])
}
