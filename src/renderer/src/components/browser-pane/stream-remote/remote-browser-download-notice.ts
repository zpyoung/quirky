import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { selectExecutionHostDisplayLabel } from '@/lib/execution-host-display-label'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host'
import type { BrowserScreencastDownloadResult } from '../../../../../shared/runtime-browser-contracts'
import {
  browserDownloadToastId,
  emitBrowserClientHostedDownloadNotice
} from '../browser-client-hosted-download-notices'
import { formatBrowserRemoteDownloadMessage } from '../browser-download-destination-toast'
import { offerRemoteBrowserDownloadCopy } from './remote-browser-download-copy'

export function showRemoteBrowserDownloadNotice(
  event: BrowserScreencastDownloadResult,
  environmentId: string,
  expectedEnvironmentPairingRevision: number | undefined,
  expectedEnvironmentRuntimeId: string
): void {
  const { download } = event
  const hostLabel = selectExecutionHostDisplayLabel(
    useAppStore.getState(),
    toRuntimeExecutionHostId(environmentId)
  )
  if (event.type === 'downloadRequested') {
    if (!event.download.savePath) {
      return
    }
    toast(
      translate('browser.serverPage.download.started', 'Downloading to {{path}} on {{host}}', {
        path: event.download.savePath,
        host: hostLabel
      }),
      { id: browserDownloadToastId(download.downloadId) }
    )
    return
  }
  const { savePath } = event.download
  const filename = savePath?.split('/').at(-1) ?? ''
  if (
    event.copyId &&
    event.download.status === 'completed' &&
    savePath &&
    filename &&
    !event.download.remoteDestination &&
    offerRemoteBrowserDownloadCopy({
      toastId: browserDownloadToastId(download.downloadId),
      savedOnServer: formatBrowserRemoteDownloadMessage({
        workspaceRelativePath: savePath,
        hostLabel
      }),
      environmentId,
      copyId: event.copyId,
      filename,
      expectedEnvironmentPairingRevision,
      expectedEnvironmentRuntimeId
    })
  ) {
    return
  }
  emitBrowserClientHostedDownloadNotice(
    {
      ...event.download,
      ...(savePath && !event.download.remoteDestination
        ? { remoteDestination: { workspaceRelativePath: savePath, hostLabel } }
        : {})
    },
    filename
  )
}
