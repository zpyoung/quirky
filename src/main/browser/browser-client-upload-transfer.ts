import {
  BROWSER_CLIENT_FILE_CHANNEL_CHUNK_MAX_BYTES,
  BROWSER_CLIENT_FILE_CHANNEL_MAX_FILES_PER_COMMAND,
  BROWSER_CLIENT_FILE_CHANNEL_PROTOCOL_VERSION,
  BROWSER_CLIENT_FILE_CHANNEL_TRANSFER_MAX_BYTES,
  BrowserClientFileChannelReadResult,
  decodeBrowserClientFileChannelChunk
} from '../../shared/browser-client-file-channel-protocol'
import type { BrowserClientHostCommandEvent } from '../../shared/browser-client-host-protocol'

export const BROWSER_CLIENT_FILE_CHANNEL_READ_METHOD = 'browser.clientHost.fileChannel.read'

type FileChannelRequest = (method: string, params: Record<string, unknown>) => Promise<unknown>
export type BrowserClientUploadChunkReader = (
  path: string,
  offset: number,
  length: number
) => Promise<unknown>

export type BrowserClientRemoteUploadFile = { remotePath: string; contents: Buffer }

export function fileChannelUploadChunkReader(
  request: FileChannelRequest,
  event: Pick<
    BrowserClientHostCommandEvent,
    | 'authorityRuntimeId'
    | 'authorityEpoch'
    | 'browserHostClientId'
    | 'browserHostGeneration'
    | 'browserPageId'
    | 'pageHostGeneration'
  >
): BrowserClientUploadChunkReader {
  const authority = {
    fileChannelProtocolVersion: BROWSER_CLIENT_FILE_CHANNEL_PROTOCOL_VERSION,
    authorityRuntimeId: event.authorityRuntimeId,
    authorityEpoch: event.authorityEpoch,
    browserHostClientId: event.browserHostClientId,
    browserHostGeneration: event.browserHostGeneration,
    browserPageId: event.browserPageId,
    pageHostGeneration: event.pageHostGeneration
  }
  return (path, offset, length) =>
    request(BROWSER_CLIENT_FILE_CHANNEL_READ_METHOD, {
      ...authority,
      workspaceRelativePath: path,
      offset,
      length
    })
}

export async function fetchBrowserClientUploadFiles(options: {
  readChunk: BrowserClientUploadChunkReader
  remotePaths: readonly string[]
}): Promise<BrowserClientRemoteUploadFile[]> {
  if (options.remotePaths.length === 0) {
    throw new Error('browser_client_upload_files_required')
  }
  if (options.remotePaths.length > BROWSER_CLIENT_FILE_CHANNEL_MAX_FILES_PER_COMMAND) {
    throw new Error('browser_client_upload_file_count_exceeded')
  }
  const files: BrowserClientRemoteUploadFile[] = []
  let transferredBytes = 0
  for (const remotePath of options.remotePaths) {
    const chunks: Buffer[] = []
    let offset = 0
    for (;;) {
      const parsed = BrowserClientFileChannelReadResult.safeParse(
        await options.readChunk(remotePath, offset, BROWSER_CLIENT_FILE_CHANNEL_CHUNK_MAX_BYTES)
      )
      if (!parsed.success) {
        throw new Error('browser_client_upload_chunk_invalid')
      }
      const chunk = decodeBrowserClientFileChannelChunk(parsed.data.contentBase64)
      if (chunk.byteLength !== parsed.data.bytesRead) {
        throw new Error('browser_client_upload_chunk_invalid')
      }
      transferredBytes += chunk.byteLength
      if (transferredBytes > BROWSER_CLIENT_FILE_CHANNEL_TRANSFER_MAX_BYTES) {
        throw new Error('browser_client_upload_too_large')
      }
      chunks.push(chunk)
      offset += chunk.byteLength
      if (parsed.data.eof) {
        break
      }
      // Why: a host that keeps returning zero bytes without eof would spin this loop forever.
      if (chunk.byteLength === 0) {
        throw new Error('browser_client_upload_transfer_stalled')
      }
    }
    files.push({ remotePath, contents: chunks.length === 1 ? chunks[0] : Buffer.concat(chunks) })
  }
  return files
}

export function readBrowserClientUploadPaths(params: Record<string, unknown>): string[] {
  const files = params.files
  if (!Array.isArray(files)) {
    throw new Error('browser_client_upload_files_required')
  }
  return files.map((file) => {
    if (typeof file !== 'string' || file.length === 0) {
      throw new Error('browser_client_upload_files_required')
    }
    return file
  })
}
