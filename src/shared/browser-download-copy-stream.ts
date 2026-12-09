export const BROWSER_DOWNLOAD_COPY_FRAME_BYTES = 256 * 1024
export const BROWSER_DOWNLOAD_COPY_WINDOW_BYTES = 8 * BROWSER_DOWNLOAD_COPY_FRAME_BYTES
export const BROWSER_DOWNLOAD_COPY_MAX_BYTES = 4 * 1024 ** 3
export const BROWSER_DOWNLOAD_COPY_IDLE_MS = 60_000
export const BROWSER_DOWNLOAD_COPY_FRAME_KIND = 0x64

export type BrowserDownloadCopyStreamEvent = { type: 'start'; size: number } | { type: 'end' }

const ACK_BYTES = 8

export function encodeBrowserDownloadCopyAck(written: number): Uint8Array {
  const ack = new Uint8Array(ACK_BYTES)
  new DataView(ack.buffer).setFloat64(0, written, true)
  return ack
}

export function decodeBrowserDownloadCopyAck(frame: Uint8Array): number | null {
  if (frame.byteLength !== ACK_BYTES) {
    return null
  }
  const written = new DataView(frame.buffer, frame.byteOffset, ACK_BYTES).getFloat64(0, true)
  return Number.isSafeInteger(written) && written >= 0 ? written : null
}

export function readBrowserDownloadCopyStreamEvent(
  value: unknown
): BrowserDownloadCopyStreamEvent | null {
  if (typeof value !== 'object' || value === null || !('type' in value)) {
    return null
  }
  if (value.type === 'end') {
    return { type: 'end' }
  }
  if (value.type === 'start' && 'size' in value) {
    const { size } = value
    if (typeof size === 'number' && Number.isSafeInteger(size) && size >= 0) {
      return { type: 'start', size }
    }
  }
  return null
}
