import { z } from 'zod'
import {
  BROWSER_CLIENT_FILE_CHANNEL_CHUNK_MAX_BYTES,
  BROWSER_CLIENT_FILE_CHANNEL_TRANSFER_MAX_BYTES,
  BrowserClientFileChannelWriteResult,
  BrowserFileTransferBase64Chunk
} from './browser-client-file-channel-protocol'

export const DESKTOP_BROWSER_BRIDGE_FILE_TRANSFER_CAPABILITY =
  'browser.desktopBridge.file-transfer.v1'
export const DESKTOP_BROWSER_BRIDGE_FILE_READ_METHOD = 'desktopBrowserBridge.fileRead'
export const DESKTOP_BROWSER_BRIDGE_DOWNLOAD_WRITE_METHOD = 'desktopBrowserBridge.downloadWrite'
export const DESKTOP_BROWSER_BRIDGE_DOWNLOAD_ABORT_METHOD = 'desktopBrowserBridge.downloadAbort'

const Identity = z.string().min(1).max(256)
const Offset = z.number().int().nonnegative().max(BROWSER_CLIENT_FILE_CHANNEL_TRANSFER_MAX_BYTES)

export const DesktopBrowserBridgeFileReadParams = z.object({
  attachmentId: Identity,
  requestId: Identity,
  path: z.string().min(1).max(4096),
  offset: Offset,
  length: z.number().int().positive().max(BROWSER_CLIENT_FILE_CHANNEL_CHUNK_MAX_BYTES)
})
export type DesktopBrowserBridgeFileReadParams = z.infer<typeof DesktopBrowserBridgeFileReadParams>

export const DesktopBrowserBridgeDownloadAbortParams = z.object({
  attachmentId: Identity,
  transferId: z.uuid()
})
export type DesktopBrowserBridgeDownloadAbortParams = z.infer<
  typeof DesktopBrowserBridgeDownloadAbortParams
>

export const DesktopBrowserBridgeDownloadWriteParams =
  DesktopBrowserBridgeDownloadAbortParams.extend({
    offset: Offset,
    contentBase64: BrowserFileTransferBase64Chunk,
    final: z.boolean()
  })
export type DesktopBrowserBridgeDownloadWriteParams = z.infer<
  typeof DesktopBrowserBridgeDownloadWriteParams
>

export const DesktopBrowserBridgeDownloadWriteResult = BrowserClientFileChannelWriteResult.pick({
  accepted: true,
  hostFilename: true
})
