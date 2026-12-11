import { RelayFrameBuffer } from '../../../shared/relay-frame-buffer'

// pty-bridge-v1: [u32 BE payload length][u8 kind][payload].
const HEADER_BYTES = 5
const MAX_PAYLOAD_BYTES = 16 * 1024 * 1024
const CMD_JSON = 0x01
const CMD_WRITE = 0x02
const CMD_SETTLED_WRITE = 0x04
const EVT_JSON = 0x81
const EVT_DATA = 0x82
const DATA_PREFIX_BYTES = 8 // ptyId, foreground process group
export const WRITE_PREFIX_BYTES = HEADER_BYTES + 4
export const SETTLED_WRITE_PREFIX_BYTES = WRITE_PREFIX_BYTES + 8

export type PendingRustPtyReply = {
  reply(message: { ok?: unknown; error?: unknown; payload?: unknown }): void
  fail(error: unknown): void
}

function allocateFrame(kind: number, bytes: number): Buffer {
  if (bytes > MAX_PAYLOAD_BYTES) {
    throw new RangeError(`quirky-terminal-host command exceeds ${MAX_PAYLOAD_BYTES} bytes`)
  }
  const frame = Buffer.allocUnsafe(HEADER_BYTES + bytes)
  frame.writeUInt32BE(bytes)
  frame[4] = kind
  return frame
}

export function encodeCommand(command: object): Buffer {
  const json = JSON.stringify(command)
  const frame = allocateFrame(CMD_JSON, Buffer.byteLength(json))
  frame.write(json, HEADER_BYTES)
  return frame
}

export function encodeWrite(ptyId: number, bytes: Buffer, start: number, end: number): Buffer {
  const frame = allocateFrame(CMD_WRITE, 4 + end - start)
  frame.writeUInt32BE(ptyId, HEADER_BYTES)
  bytes.copy(frame, WRITE_PREFIX_BYTES, start, end)
  return frame
}

export function encodeSettledWrite(id: number, ptyId: number, data: string, size: number): Buffer {
  const frame = allocateFrame(CMD_SETTLED_WRITE, SETTLED_WRITE_PREFIX_BYTES - HEADER_BYTES + size)
  frame.writeBigUInt64BE(BigInt(id), HEADER_BYTES)
  frame.writeUInt32BE(ptyId, HEADER_BYTES + 8)
  frame.write(data, SETTLED_WRITE_PREFIX_BYTES, size)
  return frame
}

export class RustPtyFrameReader {
  private readonly bytes = new RelayFrameBuffer()

  feed(
    chunk: Buffer,
    onJson: (message: unknown) => void,
    onData: (ptyId: number, data: Buffer, pgid: number) => void
  ): void {
    if (chunk.length === 0) {
      return
    }
    this.bytes.append(chunk)
    while (this.bytes.length >= HEADER_BYTES) {
      const header = this.bytes.peek(HEADER_BYTES)
      const size = header.readUInt32BE()
      const kind = header[4]
      if (
        size > MAX_PAYLOAD_BYTES ||
        (kind !== EVT_JSON && (kind !== EVT_DATA || size < DATA_PREFIX_BYTES))
      ) {
        throw new Error(`Invalid quirky-terminal-host frame (kind ${kind}, ${size} bytes)`)
      }
      if (this.bytes.length < size + HEADER_BYTES) {
        return
      }
      const frame = this.bytes.take(size + HEADER_BYTES)
      if (kind === EVT_JSON) {
        onJson(JSON.parse(frame.toString('utf8', HEADER_BYTES)))
      } else {
        onData(
          frame.readUInt32BE(HEADER_BYTES),
          frame.subarray(HEADER_BYTES + DATA_PREFIX_BYTES),
          frame.readInt32BE(HEADER_BYTES + 4)
        )
      }
    }
  }

  clear(): void {
    this.bytes.clear()
  }
}
