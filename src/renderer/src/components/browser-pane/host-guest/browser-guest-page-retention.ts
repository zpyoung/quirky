import type { BrowserGuestIdleDiscardRequest } from '../../../../../shared/browser-guest-discard-protection'
import {
  getBrowserGuestVisibility,
  reportBrowserGuestVisibility,
  reportAllBrowserGuestVisibility
} from './browser-guest-activity'

/** Main owns the deadlines; the pane makes the last synchronous visibility and veto check before freeing. */
export function installBrowserGuestPageRetention(args: {
  isBlocked: (pageId: string) => boolean
  discard: (request: BrowserGuestIdleDiscardRequest) => boolean | Promise<boolean>
}): () => void {
  const remove = window.api?.browser?.onGuestIdleDiscardDue?.(
    async (request: BrowserGuestIdleDiscardRequest) => {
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
          discarded = await args.discard(request)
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
  const removeClientReady = window.api?.browser?.onClientGuestReady?.(reportBrowserGuestVisibility)
  reportAllBrowserGuestVisibility()
  return () => {
    remove?.()
    removeClientReady?.()
  }
}
