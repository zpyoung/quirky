import {
  offerBrowserDownloadCopy,
  releaseBrowserDownloadCopy
} from '../../browser/browser-download-copy-offers'
import { browserManager } from '../../browser/browser-manager'
import type { BrowserScreencastDownloadResult } from '../../../shared/runtime-browser-contracts'

export function watchScreencastDownloads(
  browserPageId: string,
  emit: (event: BrowserScreencastDownloadResult) => void,
  deviceId: string | undefined
): () => void {
  if (!deviceId) {
    return browserManager.watchDownloads(browserPageId, emit)
  }
  let stopped = false
  const stop = browserManager.watchDownloads(browserPageId, (event) => {
    if (
      event.type !== 'downloadFinished' ||
      event.download.status !== 'completed' ||
      !event.download.savePath ||
      event.download.remoteDestination
    ) {
      emit(event)
      return
    }
    void offerBrowserDownloadCopy(deviceId, event.download.savePath).then((copyId) => {
      if (stopped) {
        if (copyId) {
          releaseBrowserDownloadCopy(deviceId, copyId)
        }
        return
      }
      emit(copyId ? { ...event, copyId } : event)
    })
  })
  return () => {
    stopped = true
    stop()
  }
}
