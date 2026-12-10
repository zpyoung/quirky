import { randomUUID } from 'node:crypto'
import { mkdirSync, rmSync } from 'node:fs'
import { open, rm, stat } from 'node:fs/promises'
import path from 'node:path'

import {
  BROWSER_CLIENT_FILE_CHANNEL_CHUNK_MAX_BYTES,
  BROWSER_CLIENT_FILE_CHANNEL_PROTOCOL_VERSION,
  BROWSER_CLIENT_FILE_CHANNEL_TRANSFER_MAX_BYTES,
  BrowserClientFileChannelWriteResult
} from '../../shared/browser-client-file-channel-protocol'
import type { BrowserClientHostedPageInventory } from '../../shared/browser-client-host-protocol'
import type { BrowserClientFileChannelTransport } from './browser-client-file-channel-transport'
import type { BrowserRemoteDownloadDestination } from '../../shared/browser-guest-events'

export const BROWSER_CLIENT_FILE_CHANNEL_WRITE_METHOD = 'browser.clientHost.fileChannel.write'
export const BROWSER_CLIENT_FILE_CHANNEL_ABORT_METHOD = 'browser.clientHost.fileChannel.abort'

export type BrowserClientDownloadRouteInput = {
  guestWebContentsId: number
  pairedTransferId?: string
}

type StagedDownloadChunk = { contentBase64: string; offset: number; final: boolean }

export type BrowserClientDownloadRoute = {
  transferId: string
  browserPageId: string
  /** Temp file main hands to Chromium; never the user's Downloads folder. */
  stagingPath: string
  complete(filename: string): Promise<BrowserRemoteDownloadDestination>
  abort(): Promise<void>
}

export type BrowserClientDownloadRouteOutcome =
  /** This composition hosts no page behind the WebContents; another one may. */
  | { kind: 'unowned' }
  | { kind: 'remote'; route: BrowserClientDownloadRoute }
  /** Mixed-version host with no file channel: the deliberate desktop Downloads carve-out. */
  | { kind: 'local-fallback' }
  /** The owning page's channel is negotiated but not usable right now: fail closed. */
  | { kind: 'unavailable' }

type RelayFilesystem = {
  // Why: Electron's will-download handler must call setSavePath synchronously, so the staging
  // directory has to exist before the handler returns.
  mkdirSync(directory: string): void
  // Why: sync so the sweep cannot delete a transfer directory a download already staged into.
  removeDirectorySync(directory: string): void
  readChunks(filePath: string, chunkBytes: number): AsyncIterable<Buffer>
  size(filePath: string): Promise<number>
  removeDirectory(directory: string): Promise<void>
}

const nodeRelayFilesystem: RelayFilesystem = {
  mkdirSync: (directory) => {
    mkdirSync(directory, { recursive: true, mode: 0o700 })
  },
  removeDirectorySync: (directory) => {
    rmSync(directory, { recursive: true, force: true })
  },
  readChunks: async function* (filePath, chunkBytes) {
    const handle = await open(filePath, 'r')
    try {
      const buffer = Buffer.alloc(chunkBytes)
      for (;;) {
        const { bytesRead } = await handle.read(buffer, 0, chunkBytes, null)
        if (bytesRead === 0) {
          return
        }
        yield buffer.subarray(0, bytesRead)
      }
    } finally {
      await handle.close()
    }
  },
  size: async (filePath) => (await stat(filePath)).size,
  removeDirectory: async (directory) => {
    await rm(directory, { recursive: true, force: true })
  }
}

export async function sendStagedDownload<T>(
  stagingPath: string,
  assertNotCanceled: () => void,
  write: (chunk: StagedDownloadChunk) => Promise<T>,
  filesystem: Pick<RelayFilesystem, 'size' | 'readChunks'> = nodeRelayFilesystem
): Promise<T> {
  assertNotCanceled()
  if ((await filesystem.size(stagingPath)) > BROWSER_CLIENT_FILE_CHANNEL_TRANSFER_MAX_BYTES) {
    throw new Error('browser_client_download_too_large')
  }
  let offset = 0
  for await (const bytes of filesystem.readChunks(
    stagingPath,
    BROWSER_CLIENT_FILE_CHANNEL_CHUNK_MAX_BYTES
  )) {
    assertNotCanceled()
    await write({ contentBase64: bytes.toString('base64'), offset, final: false })
    offset += bytes.byteLength
  }
  assertNotCanceled()
  return write({ contentBase64: '', offset, final: true })
}

/**
 * Streams a client-hosted page's download into the remote workspace. Chromium writes into a
 * main-owned temp file, the bytes are pushed over the negotiated file channel, and the temp copy is
 * always removed — the desktop Downloads folder is never used for a client-placed page.
 */
export class BrowserClientDownloadRelay {
  private readonly filesystem: RelayFilesystem

  constructor(
    private readonly options: {
      stagingRoot: string
      /** Non-page-controlled label for the execution host, shown beside the remote destination. */
      hostLabel: string
      transport: BrowserClientFileChannelTransport
      resolvePage(guestWebContentsId: number): BrowserClientHostedPageInventory | undefined
      filesystem?: RelayFilesystem
    }
  ) {
    this.filesystem = options.filesystem ?? nodeRelayFilesystem
    try {
      // Why: an abnormal exit leaves staged bytes behind, and nothing else ever revisits this root.
      this.filesystem.removeDirectorySync(options.stagingRoot)
    } catch {
      // A root that cannot be swept still accepts fresh per-transfer directories.
    }
  }

  /**
   * Ownership first: a WebContents this composition does not own is `unowned` so the caller can keep
   * asking the composition that does, instead of reading one composition's miss as permission to
   * write the bytes to the client's Downloads folder.
   */
  route(input: BrowserClientDownloadRouteInput): BrowserClientDownloadRouteOutcome {
    const page = this.options.resolvePage(input.guestWebContentsId)
    if (!page) {
      return { kind: 'unowned' }
    }
    const availability = this.options.transport.availability
    if (availability !== 'negotiated') {
      return availability === 'unsupported' && !input.pairedTransferId
        ? { kind: 'local-fallback' }
        : { kind: 'unavailable' }
    }
    const stagingId = randomUUID()
    const directory = path.join(this.options.stagingRoot, stagingId)
    const transfer: StagedTransfer = {
      transferId: input.pairedTransferId ?? stagingId,
      agentDownload: input.pairedTransferId !== undefined,
      directory,
      stagingPath: path.join(directory, 'download'),
      canceled: false,
      aborting: null
    }
    try {
      this.filesystem.mkdirSync(transfer.directory)
    } catch {
      return { kind: 'unavailable' }
    }
    return {
      kind: 'remote',
      route: {
        transferId: transfer.transferId,
        browserPageId: page.browserPageId,
        stagingPath: transfer.stagingPath,
        complete: (filename) => this.complete(page, transfer, filename),
        abort: () => this.abort(page, transfer)
      }
    }
  }

  private async complete(
    page: BrowserClientHostedPageInventory,
    transfer: StagedTransfer,
    filename: string
  ): Promise<BrowserRemoteDownloadDestination> {
    const { transferId, stagingPath } = transfer
    try {
      const authority = fileChannelAuthority(page)
      const result = await sendStagedDownload(
        stagingPath,
        () => assertNotCanceled(transfer),
        (chunk) =>
          this.write(authority, {
            transferId,
            filename,
            ...(transfer.agentDownload ? { agentDownload: true } : {}),
            ...chunk
          }),
        this.filesystem
      )
      const hostLabel = this.options.hostLabel
      if (transfer.agentDownload && result.hostFilename) {
        return { hostFilename: result.hostFilename, hostLabel }
      }
      if (!transfer.agentDownload && result.workspaceRelativePath) {
        return { workspaceRelativePath: result.workspaceRelativePath, hostLabel }
      }
      throw new Error('browser_client_download_destination_missing')
    } catch (error) {
      await this.abort(page, transfer)
      throw error
    } finally {
      await this.filesystem.removeDirectory(transfer.directory).catch(() => undefined)
    }
  }

  private async write(
    authority: ReturnType<typeof fileChannelAuthority>,
    chunk: {
      transferId: string
      filename: string
      contentBase64: string
      offset: number
      final: boolean
      agentDownload?: true
    }
  ): Promise<BrowserClientFileChannelWriteResult> {
    const parsed = BrowserClientFileChannelWriteResult.safeParse(
      await this.options.transport.request(BROWSER_CLIENT_FILE_CHANNEL_WRITE_METHOD, {
        ...authority,
        ...chunk
      })
    )
    if (!parsed.success) {
      throw new Error('browser_client_download_chunk_rejected')
    }
    return parsed.data
  }

  private abort(page: BrowserClientHostedPageInventory, transfer: StagedTransfer): Promise<void> {
    transfer.canceled = true
    // Why: a cancel and the streaming loop's own failure handler both abort the same transfer.
    transfer.aborting ??= this.dispatchAbort(page, transfer)
    return transfer.aborting
  }

  private async dispatchAbort(
    page: BrowserClientHostedPageInventory,
    transfer: StagedTransfer
  ): Promise<void> {
    await this.filesystem.removeDirectory(transfer.directory).catch(() => undefined)
    if (!this.options.transport.available) {
      return
    }
    await this.options.transport
      .request(BROWSER_CLIENT_FILE_CHANNEL_ABORT_METHOD, {
        ...fileChannelAuthority(page),
        ...(transfer.agentDownload ? { agentDownload: true } : {}),
        transferId: transfer.transferId
      })
      .catch(() => undefined)
  }
}

type StagedTransfer = {
  transferId: string
  agentDownload: boolean
  /** Owns the staged file: removing it is what keeps the staging root from growing per download. */
  directory: string
  stagingPath: string
  canceled: boolean
  aborting: Promise<void> | null
}

function assertNotCanceled(transfer: StagedTransfer): void {
  if (transfer.canceled) {
    throw new Error('browser_client_download_canceled')
  }
}

function fileChannelAuthority(page: BrowserClientHostedPageInventory) {
  return {
    fileChannelProtocolVersion: BROWSER_CLIENT_FILE_CHANNEL_PROTOCOL_VERSION,
    authorityRuntimeId: page.authorityRuntimeId,
    authorityEpoch: page.authorityEpoch,
    browserHostClientId: page.browserHostClientId,
    browserHostGeneration: page.browserHostGeneration,
    browserPageId: page.browserPageId,
    pageHostGeneration: page.pageHostGeneration
  }
}
