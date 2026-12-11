import { redactKagiSessionToken } from '../../shared/browser-url'
import { readBrowserPageStateFormData } from './browser-page-state-form-data'

const MAX_RETAINED_ENTRIES = 100
const MAX_ENTRY_LENGTH = 8192

export type BrowserClientPageSavedHistory = { entries: Electron.NavigationEntry[]; index: number }

export function readBrowserClientPageSavedHistory(
  guest: Pick<Electron.WebContents, 'getURL' | 'navigationHistory'>
): BrowserClientPageSavedHistory | null {
  const entries: Electron.NavigationEntry[] = []
  try {
    const history = guest.navigationHistory
    const originals = history.getAllEntries()
    const index = history.getActiveIndex()
    if (originals.length > MAX_RETAINED_ENTRIES || originals[index]?.url !== guest.getURL()) {
      return null
    }
    for (const entry of originals) {
      if (
        entry.url.length > MAX_ENTRY_LENGTH ||
        entry.title.length > MAX_ENTRY_LENGTH ||
        (entry.url !== 'about:blank' &&
          (!/^https?:\/\//.test(entry.url) ||
            readBrowserPageStateFormData(entry.pageState) !== 'none'))
      ) {
        return null
      }
      // Keep GET-equivalent entries, not Chromium's opaque state or form payloads.
      entries.push({ url: redactKagiSessionToken(entry.url), title: entry.title })
    }
    return { entries, index }
  } catch {
    return null
  }
}
