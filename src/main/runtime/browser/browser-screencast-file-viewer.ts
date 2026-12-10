import { app, type WebContents } from 'electron'
import { join } from 'node:path'
import { BROWSER_VIEWER_FILES_CLIENT_CAPABILITY } from '../../../shared/browser-runtime-capabilities'
import type { BrowserScreencastResult } from '../../../shared/runtime-browser-contracts'
import { BrowserClientUploadStaging } from '../../browser/browser-client-upload-staging'
import { addBrowserViewerFiles } from '../../browser/browser-viewer-files'

let staging: BrowserClientUploadStaging | undefined

export function attachScreencastBrowserFileViewer(
  guest: WebContents,
  browserPageId: string,
  subscriptionId: string,
  fileTransfers: 1 | undefined,
  stream: {
    clientKind?: 'mobile' | 'runtime'
    clientCapabilities?: readonly string[]
    pairedDeviceId?: string
    emit?: (event: BrowserScreencastResult) => void
    canTransferFiles?: (browserPageId: string) => boolean
  }
): (() => void) | null {
  const { pairedDeviceId, emit, canTransferFiles } = stream
  if (
    fileTransfers !== 1 ||
    stream.clientKind !== 'runtime' ||
    !stream.clientCapabilities?.includes(BROWSER_VIEWER_FILES_CLIENT_CAPABILITY) ||
    !pairedDeviceId ||
    !emit ||
    !canTransferFiles ||
    guest.isDestroyed()
  ) {
    return null
  }
  staging ??= new BrowserClientUploadStaging(
    join(app.getPath('sessionData'), 'browser-viewer-files')
  )
  return addBrowserViewerFiles({
    guest,
    pageId: browserPageId,
    subscriptionId,
    deviceId: pairedDeviceId,
    emit,
    canTransferFiles: () => canTransferFiles(browserPageId),
    staging
  })
}
