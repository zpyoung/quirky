import type { BrowserGuestIdleDiscardRequest } from '../../../../../shared/browser-guest-discard-protection'
import {
  getBrowserGuestVisibility,
  reportAllBrowserGuestVisibility
} from './browser-guest-activity'

/** Main owns the deadlines; the pane makes the last synchronous visibility and veto check before freeing. */
export function installBrowserGuestPageRetention(args: {
  isBlocked: (pageId: string) => boolean
  discard: (pageId: string) => void
}): () => void {
  const remove = window.api?.browser?.onGuestIdleDiscardDue?.(
    (request: BrowserGuestIdleDiscardRequest) => {
      let discarded = false
      try {
        const entry = getBrowserGuestVisibility(request.browserPageId)
        if (
          entry &&
          !entry.visible &&
          entry.generation === request.generation &&
          entry.webview.getWebContentsId() === request.webContentsId &&
          !args.isBlocked(request.browserPageId)
        ) {
          args.discard(request.browserPageId)
          discarded = true
        }
      } catch {
        // An unreadable or detached guest consumes this attempt.
      } finally {
        if (!discarded) {
          window.api?.browser?.refuseGuestIdleDiscard?.(request)
        }
      }
    }
  )
  // Main may have restarted its books; replay what each pane decided.
  reportAllBrowserGuestVisibility()
  return remove ?? (() => {})
}
