import { hasBrowserGuestEdits } from './browser-guest-edit-state'
import { readBrowserGuestCurrentFormData } from './browser-page-state-form-data'

const checkedBeforeInPage = new WeakSet<Electron.WebContents>()
const formResults = new WeakSet<Electron.WebContents>()

export function preserveBrowserGuestFormData(guest: Electron.WebContents): void {
  if (checkedBeforeInPage.has(guest) || formResults.has(guest) || hasBrowserGuestEdits(guest)) {
    return
  }
  // History API updates can erase the saved request body without replacing the document.
  checkedBeforeInPage.add(guest)
  if (readBrowserGuestCurrentFormData(guest) !== 'none') {
    formResults.add(guest)
  }
}

export function clearBrowserGuestFormData(guest: Electron.WebContents): void {
  checkedBeforeInPage.delete(guest)
  formResults.delete(guest)
}

export type BrowserGuestDiscardBlock =
  | 'gone'
  | 'audio'
  | 'capture'
  | 'devtools'
  | 'debugger'
  | 'edits'
  | 'loading'
  | 'form-data'
  | 'history-unavailable'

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
  // Page content comes before 'debugger' and 'loading', which would otherwise hide it from
  // holdsUnrestorableBrowserGuestState.
  if (hasBrowserGuestEdits(guest)) {
    return 'edits'
  }
  if (formResults.has(guest)) {
    return 'form-data'
  }
  // Memory Saver restores with GET; do not discard a POST result or an unknown history entry.
  const formData = readBrowserGuestCurrentFormData(guest)
  if (formData === 'form-data') {
    formResults.add(guest)
    return 'form-data'
  }
  if (guest.debugger.isAttached()) {
    return 'debugger'
  }
  if (guest.isLoading()) {
    return 'loading'
  }
  if (formData === 'unknown') {
    return 'history-unavailable'
  }
  return null
}

const UNRESTORABLE_STATE_BLOCKS: ReadonlySet<BrowserGuestDiscardBlock | null> = new Set([
  'audio',
  'capture',
  'devtools',
  'edits',
  'form-data'
])

/** The worktree budget must bound memory, so transient or unknown blocks do not hold a page there. */
export function holdsUnrestorableBrowserGuestState(
  guest: Electron.WebContents,
  options: { devToolsActive: boolean }
): boolean {
  return UNRESTORABLE_STATE_BLOCKS.has(readBrowserGuestDiscardBlock(guest, options))
}
