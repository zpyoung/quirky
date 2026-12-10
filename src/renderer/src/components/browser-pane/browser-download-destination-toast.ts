import { toast } from 'sonner'
import type {
  BrowserDownloadFinishedEvent,
  BrowserRemoteDownloadDestination
} from '../../../../shared/browser-guest-events'
import { translate } from '@/i18n/i18n'

export function formatBrowserRemoteDownloadMessage(
  destination: BrowserRemoteDownloadDestination
): string {
  return translate(
    'auto.components.browser.pane.download.savedToRemote',
    'Saved to {{value1}} on {{value2}}',
    {
      value1:
        'workspaceRelativePath' in destination
          ? destination.workspaceRelativePath
          : destination.hostFilename,
      value2: destination.hostLabel
    }
  )
}

// Why: a client-hosted download never lands in this desktop's Downloads folder, so the completion
// notice must name the remote path and host instead of implying a local save.
export function emitBrowserRemoteDownloadToast(event: BrowserDownloadFinishedEvent): boolean {
  if (event.status !== 'completed' || !event.remoteDestination) {
    return false
  }
  toast.success(formatBrowserRemoteDownloadMessage(event.remoteDestination))
  return true
}
