import {
  BROWSER_DOWNLOAD_COPY_FRAME_BYTES,
  BROWSER_DOWNLOAD_COPY_FRAME_KIND,
  BROWSER_DOWNLOAD_COPY_IDLE_MS,
  BROWSER_DOWNLOAD_COPY_WINDOW_BYTES,
  decodeBrowserDownloadCopyAck,
  type BrowserDownloadCopyStreamEvent
} from '../../shared/browser-download-copy-stream'
import type { RpcBinarySender } from '../runtime/rpc/rpc-binary-sender'
import {
  assertBrowserDownloadCopyUnchanged,
  type BrowserDownloadCopySource
} from './browser-download-copy-offers'
import { BrowserError } from './browser-error'

type CopyStreamTransport = {
  emit: (event: BrowserDownloadCopyStreamEvent) => void
  sendBinary: RpcBinarySender
  registerBinaryMessageHandler: (handler: (frame: Uint8Array) => void) => () => void
  signal?: AbortSignal
}

export async function streamBrowserDownloadCopy(
  { handle, identity }: BrowserDownloadCopySource,
  { emit, sendBinary, registerBinaryMessageHandler, signal }: CopyStreamTransport
): Promise<void> {
  const { size } = identity
  let sent = 0
  let acked = 0
  let failure: Error | undefined
  let wake: (() => void) | undefined
  const notify = (): void => {
    wake?.()
  }
  const unregister = registerBinaryMessageHandler((frame) => {
    const offset = decodeBrowserDownloadCopyAck(frame)
    if (
      offset === null ||
      offset < acked ||
      offset > sent ||
      (offset !== size && offset % BROWSER_DOWNLOAD_COPY_FRAME_BYTES !== 0)
    ) {
      failure ??= new BrowserError(
        'browser_error',
        'The desktop sent an invalid download acknowledgement.'
      )
      notify()
    } else if (offset > acked) {
      acked = offset
      notify()
    }
  })
  signal?.addEventListener('abort', notify)
  const assertActive = (): void => {
    signal?.throwIfAborted()
    if (failure) {
      throw failure
    }
  }
  const waitForAck = async (requiredOffset: number): Promise<void> => {
    assertActive()
    while (acked < requiredOffset) {
      const wait = Promise.withResolvers<void>()
      const timer = setTimeout(() => {
        wake = undefined
        wait.reject(
          new BrowserError('browser_error', 'The desktop stopped receiving the download.')
        )
      }, BROWSER_DOWNLOAD_COPY_IDLE_MS).unref()
      wake = () => {
        clearTimeout(timer)
        wake = undefined
        wait.resolve()
      }
      await wait.promise
      assertActive()
    }
  }
  const frameCount = BROWSER_DOWNLOAD_COPY_WINDOW_BYTES / BROWSER_DOWNLOAD_COPY_FRAME_BYTES
  const buffers: Buffer[] = []
  try {
    assertActive()
    emit({ type: 'start', size })
    for (let index = 0; sent < size; index += 1) {
      const length = Math.min(BROWSER_DOWNLOAD_COPY_FRAME_BYTES, size - sent)
      // The previous owner of this buffer must be fully acknowledged before reuse.
      const slot = index % frameCount
      await waitForAck(
        sent + BROWSER_DOWNLOAD_COPY_FRAME_BYTES - BROWSER_DOWNLOAD_COPY_WINDOW_BYTES
      )
      let buffer = buffers[slot]
      if (!buffer) {
        buffer = Buffer.allocUnsafe(1 + length)
        buffer[0] = BROWSER_DOWNLOAD_COPY_FRAME_KIND
        buffers.push(buffer)
      }
      for (let read = 0; read < length;) {
        const { bytesRead } = await handle.read(buffer, 1 + read, length - read, sent + read)
        if (bytesRead === 0) {
          throw new BrowserError('browser_error', 'The download could not be read on the server.')
        }
        read += bytesRead
      }
      await assertBrowserDownloadCopyUnchanged(handle, identity)
      assertActive()
      sent += length
      const result = sendBinary(buffer.subarray(0, 1 + length))
      if (result === false || result === 'backlogged') {
        throw new BrowserError('browser_error', 'The connection to the desktop closed.')
      }
    }
    await waitForAck(size)
    await assertBrowserDownloadCopyUnchanged(handle, identity)
    assertActive()
    emit({ type: 'end' })
  } finally {
    signal?.removeEventListener('abort', notify)
    unregister()
  }
}
