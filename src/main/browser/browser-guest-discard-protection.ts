import { hasBrowserGuestEdits } from './browser-guest-edit-state'

export type BrowserGuestDiscardBlock =
  | 'gone'
  | 'audio'
  | 'capture'
  | 'devtools'
  | 'debugger'
  | 'edits'
  | 'loading'

/** Why freeing this page would lose something a reload cannot bring back; null when it is safe. */
export function readBrowserGuestDiscardBlock(
  guest: Electron.WebContents,
  options: { devToolsActive: boolean }
): BrowserGuestDiscardBlock | null {
  if (guest.isDestroyed()) {
    return 'gone'
  }
  if (guest.isCurrentlyAudible()) {
    return 'audio'
  }
  if (guest.isBeingCaptured()) {
    return 'capture'
  }
  if (options.devToolsActive) {
    return 'devtools'
  }
  if (guest.debugger.isAttached()) {
    return 'debugger'
  }
  if (hasBrowserGuestEdits(guest)) {
    return 'edits'
  }
  if (guest.isLoading()) {
    return 'loading'
  }
  return null
}
