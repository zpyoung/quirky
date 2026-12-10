import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import {
  DESKTOP_BROWSER_BRIDGE_DOWNLOAD_ABORT_METHOD,
  DESKTOP_BROWSER_BRIDGE_DOWNLOAD_WRITE_METHOD,
  DESKTOP_BROWSER_BRIDGE_FILE_READ_METHOD,
  DesktopBrowserBridgeDownloadWriteResult
} from '../../../shared/desktop-browser-bridge-file-transfer-protocol'
import { withRemoteCliBrowserDownloadRoute } from '../../runtime/desktop-browser-bridge/remote-cli-browser-scope'
import type { RpcResponse } from '../../runtime/rpc/core'
import { BrowserError } from '../browser-error'
import {
  sendStagedDownload,
  type BrowserClientDownloadRoute
} from '../browser-client-download-relay'
import { BrowserClientUploadStaging } from '../browser-client-upload-staging'
import {
  fetchBrowserClientUploadFiles,
  readBrowserClientUploadPaths
} from '../browser-client-upload-transfer'
import type { DesktopBrowserBridgeHostChannel } from './desktop-browser-bridge-connection'

type Dispatch = (params: Record<string, unknown>) => Promise<RpcResponse>
const TransferId = z.uuid()

export class DesktopBrowserBridgeHostFiles {
  private readonly uploads: BrowserClientUploadStaging
  private readonly downloadRoot: string
  private readonly swept: Promise<void>

  constructor(stagingRoot: string) {
    this.uploads = new BrowserClientUploadStaging(join(stagingRoot, 'uploads'))
    this.downloadRoot = join(stagingRoot, 'downloads')
    this.swept = rm(this.downloadRoot, { recursive: true, force: true }).catch(() => undefined)
  }

  async upload(
    params: Record<string, unknown>,
    workspaceId: string,
    host: DesktopBrowserBridgeHostChannel,
    dispatch: Dispatch,
    signal: AbortSignal | undefined
  ): Promise<RpcResponse> {
    const files = await fetchBrowserClientUploadFiles({
      remotePaths: readBrowserClientUploadPaths(params),
      readChunk: (path, offset, length) => {
        signal?.throwIfAborted()
        return host.request(DESKTOP_BROWSER_BRIDGE_FILE_READ_METHOD, {
          requestId: host.requestId,
          path,
          offset,
          length
        })
      }
    })
    signal?.throwIfAborted()
    const staged = await this.uploads.stage({
      browserPageId: workspaceId,
      pageHostGeneration: 1,
      files
    })
    files.length = 0
    let accepted = false
    try {
      signal?.throwIfAborted()
      const result = await dispatch({ ...params, files: staged.localFilePaths })
      accepted = result.ok
      return result
    } finally {
      // Chromium still reads the staged copies after a successful upload.
      if (!accepted) {
        await this.uploads.release(staged.stagingId).catch(() => undefined)
      }
    }
  }

  async download(
    params: Record<string, unknown>,
    host: DesktopBrowserBridgeHostChannel,
    hostLabel: string,
    dispatch: Dispatch,
    signal: AbortSignal | undefined,
    hostRevoked: AbortSignal | undefined
  ): Promise<RpcResponse> {
    const { downloadTransferId, ...target } = params
    const transfer = TransferId.safeParse(downloadTransferId)
    if (!transfer.success) {
      throw new BrowserError(
        'invalid_argument',
        'The SSH host did not reserve a download transfer.'
      )
    }
    const transferId = transfer.data
    await this.swept
    await mkdir(this.downloadRoot, { mode: 0o700, recursive: true })
    const directory = await mkdtemp(join(this.downloadRoot, 'transfer-'))
    const stagingPath = join(directory, 'download')
    const remove = () => rm(directory, { recursive: true, force: true }).catch(() => undefined)
    let aborting: Promise<void> | undefined
    const abort = (): Promise<void> => {
      aborting ??= Promise.all([
        remove(),
        host
          .request(DESKTOP_BROWSER_BRIDGE_DOWNLOAD_ABORT_METHOD, { transferId })
          .catch(() => undefined)
      ]).then(() => undefined)
      return aborting
    }
    const onRevoked = (): void => {
      void abort()
    }
    const route: BrowserClientDownloadRoute = {
      transferId,
      browserPageId: typeof target.page === 'string' ? target.page : '',
      stagingPath,
      complete: async () => {
        try {
          const result = await sendStagedDownload(
            stagingPath,
            () => {
              hostRevoked?.throwIfAborted()
              if (aborting) {
                throw new Error('browser_client_download_canceled')
              }
            },
            async (chunk) =>
              DesktopBrowserBridgeDownloadWriteResult.parse(
                await host.request(DESKTOP_BROWSER_BRIDGE_DOWNLOAD_WRITE_METHOD, {
                  transferId,
                  ...chunk
                })
              )
          )
          if (!result.hostFilename) {
            throw new Error('browser_client_download_destination_missing')
          }
          return { hostFilename: result.hostFilename, hostLabel }
        } catch (error) {
          await abort()
          throw error
        } finally {
          hostRevoked?.removeEventListener('abort', onRevoked)
          await remove()
        }
      },
      abort: async () => {
        hostRevoked?.removeEventListener('abort', onRevoked)
        await abort()
      }
    }
    hostRevoked?.addEventListener('abort', onRevoked, { once: true })
    try {
      signal?.throwIfAborted()
      const response = await withRemoteCliBrowserDownloadRoute(route, () =>
        dispatch({ ...target, path: stagingPath })
      )
      if (!response.ok && response.error.code === 'browser_download_in_progress') {
        return {
          ...response,
          error: { ...response.error, message: 'The desktop is still transferring the download.' }
        }
      }
      if (!response.ok) {
        await route.abort()
      }
      return response.ok ? { ...response, result: null } : response
    } catch (error) {
      await route.abort()
      throw error
    }
  }
}
