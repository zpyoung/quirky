import { ipcMain } from 'electron'
import {
  BrowserServerDownloadCopyRequest,
  type BrowserServerDownloadCopyResult
} from '../../shared/browser-server-download-copy'
import {
  cancelBrowserServerDownloadCopy,
  copyBrowserServerDownloadHere
} from '../browser/browser-server-download-copy'
import { isTrustedBrowserRenderer } from './browser-renderer-trust'
import { abortWhenRendererGone } from './renderer-lifetime-abort'

export function registerBrowserServerDownloadCopyHandlers(): void {
  ipcMain.removeHandler('browser:copyServerDownload')
  ipcMain.removeHandler('browser:cancelServerDownloadCopy')
  ipcMain.handle(
    'browser:copyServerDownload',
    async (event, args: unknown): Promise<BrowserServerDownloadCopyResult> => {
      if (!isTrustedBrowserRenderer(event.sender)) {
        throw new Error('Not allowed.')
      }
      const request = BrowserServerDownloadCopyRequest.parse(args)
      const lifetime = abortWhenRendererGone(event.sender)
      try {
        return await copyBrowserServerDownloadHere(request, event.sender.id, lifetime.signal)
      } finally {
        lifetime.dispose()
      }
    }
  )
  ipcMain.handle(
    'browser:cancelServerDownloadCopy',
    (event, args: { copyId?: unknown }) =>
      isTrustedBrowserRenderer(event.sender) &&
      typeof args?.copyId === 'string' &&
      cancelBrowserServerDownloadCopy(args.copyId, event.sender.id)
  )
}
