import type { PipedChildProcess } from '@quirky/process-host/process-spec'
import {
  WRITE_ACCEPTED,
  writeRefused,
  writeUnverifiable,
  type WriteSettlement
} from '../../../shared/pty-write-settlement'
import { PtyInputQueueFullError } from '../daemon-errors'
import {
  encodeSettledWrite,
  encodeWrite,
  SETTLED_WRITE_PREFIX_BYTES,
  WRITE_PREFIX_BYTES,
  type PendingRustPtyReply
} from './rust-pty-wire'

const MAX_QUEUED_INPUT_BYTES = 16 * 1024 * 1024
const WRITE_CHUNK_BYTES = 64 * 1024
const WRITE_RECEIPT_TIMEOUT_MS = 5_000
const MAX_PENDING_WRITE_RECEIPTS = 1_024

function legacyFrameBytes(size: number): number {
  return size + Math.ceil(size / WRITE_CHUNK_BYTES) * WRITE_PREFIX_BYTES
}

export class RustPtyBridgeInput {
  supportsReceipts = false
  private pendingReceipts = 0

  constructor(
    private readonly stdin: PipedChildProcess['stdin'],
    private readonly pending: Map<number, PendingRustPtyReply>,
    private readonly allocateId: () => number,
    private readonly retireIfIdle: () => void
  ) {}

  write(ptyId: number, data: string | Buffer): void {
    const size = typeof data === 'string' ? Buffer.byteLength(data) : data.length
    if (size === 0) {
      return
    }
    if (this.stdin.writableLength + legacyFrameBytes(size) > MAX_QUEUED_INPUT_BYTES) {
      throw new PtyInputQueueFullError()
    }
    const bytes = typeof data === 'string' ? Buffer.from(data) : data
    for (let start = 0; start < size; start += WRITE_CHUNK_BYTES) {
      this.stdin.write(encodeWrite(ptyId, bytes, start, Math.min(start + WRITE_CHUNK_BYTES, size)))
    }
  }

  writeWithSettlement(ptyId: number, data: string): WriteSettlement | Promise<WriteSettlement> {
    if (data.length === 0) {
      return WRITE_ACCEPTED
    }
    if (!this.supportsReceipts) {
      try {
        this.write(ptyId, data)
        return writeUnverifiable('native_admission_unavailable', true)
      } catch (error) {
        return error instanceof PtyInputQueueFullError
          ? writeRefused('transport_queue_full')
          : writeUnverifiable('transport_settlement_lost', true)
      }
    }

    const size = Buffer.byteLength(data)
    const frameBytes = Math.max(size + SETTLED_WRITE_PREFIX_BYTES, legacyFrameBytes(size))
    if (
      this.stdin.writableLength + frameBytes > MAX_QUEUED_INPUT_BYTES ||
      this.pendingReceipts >= MAX_PENDING_WRITE_RECEIPTS
    ) {
      return writeRefused('transport_queue_full')
    }
    const id = this.allocateId()
    const frame = encodeSettledWrite(id, ptyId, data, size)
    const { promise, resolve } = Promise.withResolvers<WriteSettlement>()
    const finish = (settlement: WriteSettlement): void => {
      if (this.pending.delete(id)) {
        this.pendingReceipts--
        clearTimeout(timer)
        resolve(settlement)
        this.retireIfIdle()
      }
    }
    const lost = (): void => finish(writeUnverifiable('transport_settlement_lost', true))
    const timer = setTimeout(
      () => finish(writeUnverifiable('settlement_timeout', true)),
      WRITE_RECEIPT_TIMEOUT_MS
    )
    this.pendingReceipts++
    this.pending.set(id, {
      fail: lost,
      reply: ({ ok, payload }) => {
        if (
          ok !== true ||
          !payload ||
          typeof payload !== 'object' ||
          !('writeAdmission' in payload)
        ) {
          lost()
          return
        }
        switch (payload.writeAdmission) {
          case 'accepted':
            finish(WRITE_ACCEPTED)
            break
          case 'queueFull':
            finish(writeRefused('transport_queue_full'))
            break
          case 'closed':
            finish(writeRefused('provider_refused_write'))
            break
          case 'unverifiable':
            finish(writeUnverifiable('provider_threw_after_handoff', true))
            break
          default:
            lost()
        }
      }
    })
    try {
      this.stdin.write(frame)
    } catch {
      // A synchronous stream error cannot prove the native reader missed the frame.
      lost()
    }
    return promise
  }
}
