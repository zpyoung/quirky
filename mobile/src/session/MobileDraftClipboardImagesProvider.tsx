import type { ReactNode } from 'react'
import { HistoryCopyProvider } from '../agent-history/MobileHistoryActionSheets'
import { GitHubDraftClipboardImagesContext } from '../components/GitHubDraftClipboardImages'
import { useClipboardReader, useClipboardWriter } from '../platform/clipboard'

/** Session-route provider: the only mount that calls the clipboard reader and writer, under the
 *  session route's `native.clipboard.read` and `native.clipboard.write` grants. Kept out of the
 *  shared draft-images module so routes without the grants never reach the call sites. The
 *  writer also feeds Copy context when agent history is opened in-page from a session, which
 *  was opened with the write grant; the standalone history page keeps its selectable fallback. */
export function MobileDraftClipboardImagesProvider({ children }: { children: ReactNode }) {
  const { readImage } = useClipboardReader()
  const { writeText } = useClipboardWriter()
  return (
    <HistoryCopyProvider writeText={writeText}>
      <GitHubDraftClipboardImagesContext.Provider value={readImage}>
        {children}
      </GitHubDraftClipboardImagesContext.Provider>
    </HistoryCopyProvider>
  )
}
