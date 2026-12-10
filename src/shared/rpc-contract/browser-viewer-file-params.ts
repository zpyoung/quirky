import { z } from 'zod'
import {
  BROWSER_CLIENT_FILE_CHANNEL_MAX_FILES_PER_COMMAND,
  BROWSER_CLIENT_FILE_CHANNEL_TRANSFER_MAX_BYTES,
  BrowserFileTransferBase64Chunk
} from '../browser-client-file-channel-protocol'

const ViewerFileRequest = z.object({ requestId: z.uuid() })
const DropCoordinate = z.number().nonnegative().max(16384)

export const ViewerFileDropPrepare = z.object({
  subscriptionId: z.string().min(1).max(512),
  page: z.string().min(1).max(256),
  expectUrl: z.string().min(1).max(16_384),
  x: DropCoordinate,
  y: DropCoordinate
})

export const ViewerFileBegin = ViewerFileRequest.extend({
  files: z
    .array(
      z.object({
        filename: z.string().min(1).max(255),
        byteLength: z
          .number()
          .int()
          .nonnegative()
          .max(BROWSER_CLIENT_FILE_CHANNEL_TRANSFER_MAX_BYTES)
      })
    )
    .min(1)
    .max(BROWSER_CLIENT_FILE_CHANNEL_MAX_FILES_PER_COMMAND)
})

export const ViewerFileWrite = ViewerFileRequest.extend({
  fileIndex: z
    .number()
    .int()
    .nonnegative()
    .max(BROWSER_CLIENT_FILE_CHANNEL_MAX_FILES_PER_COMMAND - 1),
  offset: z.number().int().nonnegative().max(BROWSER_CLIENT_FILE_CHANNEL_TRANSFER_MAX_BYTES),
  contentBase64: BrowserFileTransferBase64Chunk
})

export const ViewerFileFinish = ViewerFileRequest.extend({ accept: z.boolean() })
