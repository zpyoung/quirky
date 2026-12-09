import { randomUUID } from 'node:crypto'
import { mkdir, open, rm, type FileHandle } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import {
  BROWSER_CLIENT_FILE_CHANNEL_MAX_ACTIVE_DOWNLOADS,
  BROWSER_CLIENT_FILE_CHANNEL_TRANSFER_MAX_BYTES,
  decodeBrowserClientFileChannelChunk
} from '../../shared/browser-client-file-channel-protocol'
import { BrowserError } from '../browser/browser-error'
import { renameDurable } from '../durable-file-write'

type DownloadResult = { path: string } | { failure: string }
type DownloadChunk = { transferId: string; offset: number; contentBase64: string; final: boolean }
type Transfer = {
  ownerId: string
  generation?: number
  path: string
  tempPath: string
  file?: FileHandle
  received: number
  busy: boolean
  timer?: ReturnType<typeof setTimeout>
  finish(result: DownloadResult): void
}

const MAX_PATH_DOWNLOADS_PER_ATTACHMENT = 4
const IDLE_TIMEOUT_MS = 10 * 60_000

/** A desktop can stream bytes only to the destination its host chose for this transfer. */
export class BrowserPathDownloadReceiver {
  private readonly transfers = new Map<string, Transfer>()

  reserve(ownerId: string, path: string, generation?: number) {
    if (!isAbsolute(path)) {
      throw new BrowserError('invalid_argument', `--path must be an absolute path: ${path}`)
    }
    let owned = 0
    for (const transfer of this.transfers.values()) {
      if (transfer.ownerId === ownerId && transfer.generation === generation) {
        owned++
      }
    }
    if (
      owned >= (generation === undefined ? MAX_PATH_DOWNLOADS_PER_ATTACHMENT : 1) ||
      this.transfers.size >= BROWSER_CLIENT_FILE_CHANNEL_MAX_ACTIVE_DOWNLOADS
    ) {
      throw new BrowserError(
        'browser_download_busy',
        'Another download is still waiting on this browser.'
      )
    }
    const transferId = randomUUID()
    const finished = Promise.withResolvers<DownloadResult>()
    let outcome: DownloadResult | undefined
    const entry = {
      ownerId,
      generation,
      path,
      tempPath: join(dirname(path), `.quirky-browser-download-${transferId}.tmp`),
      received: 0,
      busy: false,
      finish: (result: DownloadResult) => {
        if (!outcome) {
          outcome = result
          finished.resolve(result)
        }
      }
    }
    this.transfers.set(transferId, entry)
    this.armIdleTimeout(transferId, entry)
    return {
      transferId,
      finished: finished.promise,
      get outcome() {
        return outcome
      },
      release: () => this.abort(ownerId, transferId, generation)
    }
  }

  async write(
    ownerId: string,
    chunk: DownloadChunk,
    generation?: number
  ): Promise<{ hostFilename?: string }> {
    const { transferId } = chunk
    const transfer = this.ownedTransfer(ownerId, transferId, generation)
    if (!transfer || transfer.busy) {
      throw new Error('browser_download_transfer_unavailable')
    }
    clearTimeout(transfer.timer)
    transfer.busy = true
    try {
      const bytes = decodeBrowserClientFileChannelChunk(chunk.contentBase64)
      if (chunk.offset !== transfer.received) {
        throw new Error('browser_download_transfer_out_of_order')
      }
      if (transfer.received + bytes.byteLength > BROWSER_CLIENT_FILE_CHANNEL_TRANSFER_MAX_BYTES) {
        throw new Error('browser_download_transfer_too_large')
      }
      if (!transfer.file) {
        await mkdir(dirname(transfer.path), { recursive: true })
        this.assertCurrent(transferId, transfer)
        transfer.file = await open(transfer.tempPath, 'wx', 0o600)
        this.assertCurrent(transferId, transfer)
      }
      await transfer.file.writeFile(bytes)
      this.assertCurrent(transferId, transfer)
      transfer.received += bytes.byteLength
      if (!chunk.final) {
        this.armIdleTimeout(transferId, transfer)
        return {}
      }
      await transfer.file.sync()
      await transfer.file.close()
      this.assertCurrent(transferId, transfer)
      // Revocation can stop staging, but cannot undo a rename once it has started.
      this.transfers.delete(transferId)
      await renameDurable(transfer.tempPath, transfer.path)
      transfer.finish({ path: transfer.path })
      return { hostFilename: basename(transfer.path) }
    } catch (error) {
      this.transfers.delete(transferId)
      transfer.finish({
        failure: `Could not save the download to ${transfer.path}: ${String(error)}`
      })
      await this.removeTemp(transfer)
      // The desktop never receives the host path, including on save errors.
      throw new BrowserError('browser_download_failed', 'The host could not save the download.')
    } finally {
      transfer.busy = false
    }
  }

  abort(ownerId: string, transferId: string, generation?: number): boolean {
    const transfer = this.ownedTransfer(ownerId, transferId, generation)
    if (!transfer) {
      return false
    }
    this.fail(transferId, transfer, 'The download was canceled or interrupted.')
    return true
  }

  releaseOwner(ownerId: string, generation?: number): void {
    for (const [id, transfer] of this.transfers) {
      if (
        transfer.ownerId === ownerId &&
        (generation === undefined || transfer.generation === generation)
      ) {
        this.fail(id, transfer, 'The browser stopped sharing this download.')
      }
    }
  }

  private fail(id: string, transfer: Transfer, failure: string): void {
    clearTimeout(transfer.timer)
    this.transfers.delete(id)
    transfer.finish({ failure })
    if (!transfer.busy && transfer.file) {
      void this.removeTemp(transfer)
    }
  }

  private async removeTemp(transfer: Transfer): Promise<void> {
    if (transfer.file) {
      await transfer.file.close().catch(() => undefined)
      await rm(transfer.tempPath, { force: true }).catch(() => undefined)
    }
  }

  private assertCurrent(id: string, transfer: Transfer): void {
    if (this.transfers.get(id) !== transfer) {
      throw new Error('browser_download_transfer_aborted')
    }
  }

  private ownedTransfer(
    ownerId: string,
    id: string,
    generation: number | undefined
  ): Transfer | undefined {
    const transfer = this.transfers.get(id)
    return transfer?.ownerId === ownerId && transfer.generation === generation
      ? transfer
      : undefined
  }

  private armIdleTimeout(id: string, transfer: Transfer): void {
    transfer.timer = setTimeout(
      () => this.fail(id, transfer, 'The browser stopped sending the download.'),
      IDLE_TIMEOUT_MS
    )
    transfer.timer.unref()
  }
}
