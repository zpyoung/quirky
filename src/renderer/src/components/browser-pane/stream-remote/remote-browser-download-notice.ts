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

export function showRemoteBrowserDownloadNotice(
  event: BrowserScreencastDownloadResult,
  environmentId: string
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
  emitBrowserClientHostedDownloadNotice(
    {
      ...event.download,
      ...(savePath && !event.download.remoteDestination
        ? { remoteDestination: { workspaceRelativePath: savePath, hostLabel } }
        : {})
    },
    savePath?.split('/').at(-1) ?? ''
  )
}
