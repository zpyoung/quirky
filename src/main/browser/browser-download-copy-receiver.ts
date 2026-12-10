import type { FileHandle } from 'node:fs/promises'
import {
  BROWSER_DOWNLOAD_COPY_FRAME_BYTES,
  BROWSER_DOWNLOAD_COPY_FRAME_KIND,
  BROWSER_DOWNLOAD_COPY_IDLE_MS,
  BROWSER_DOWNLOAD_COPY_MAX_BYTES,
  BROWSER_DOWNLOAD_COPY_WINDOW_BYTES,
  encodeBrowserDownloadCopyAck,
  readBrowserDownloadCopyStreamEvent
} from '../../shared/browser-download-copy-stream'
import type {
  RemoteRuntimeSubscription,
  RemoteRuntimeSubscriptionCallbacks
} from '../../shared/remote-runtime-client'
import { writeDownloadBytes } from '../ipc/filesystem/filesystem-download-promotion'

type CopyReceiverOptions = {
  file: FileHandle
  expectedRuntimeId: string
  signal: AbortSignal
  connect: (
    callbacks: RemoteRuntimeSubscriptionCallbacks,
    signal: AbortSignal
  ) => Promise<RemoteRuntimeSubscription>
  onFailure: () => void
  isCancel: (error: unknown) => boolean
}

type CopyStreamFailure = { error: unknown }

export async function receiveBrowserDownloadCopy({
  file,
  expectedRuntimeId,
  signal,
  connect,
  onFailure,
  isCancel
}: CopyReceiverOptions): Promise<void> {
  const { promise: completed, resolve: complete } =
    Promise.withResolvers<CopyStreamFailure | null>()
  const stopTransport = new AbortController()
  let subscription: RemoteRuntimeSubscription | undefined
  let size: number | null = null
  let received = 0
  let written = 0
  let settled = false
  let writes = Promise.resolve()
  const resolve = (failure: CopyStreamFailure | null): void => {
    if (!settled) {
      settled = true
      clearTimeout(stall)
      if (failure) {
        onFailure()
      }
      complete(failure)
    }
  }
  const fail = (error: unknown): void => resolve({ error })
  const onStopped = (): void => fail(new Error('The server stopped sending the download.'))
  const stall = setTimeout(onStopped, BROWSER_DOWNLOAD_COPY_IDLE_MS).unref()
  const onAbort = (): void => fail(signal.reason)
  const sendAck = (): void => {
    if (subscription && !subscription.sendBinary(encodeBrowserDownloadCopyAck(written))) {
      onStopped()
    }
  }
  if (signal.aborted) {
    onAbort()
  } else {
    signal.addEventListener('abort', onAbort, { once: true })
    void connect(
      {
        onResponse: (response) => {
          if (settled) {
            return
          }
          if (!response.ok) {
            fail(new Error(response.error.message))
            return
          }
          if (response._meta.runtimeId !== expectedRuntimeId) {
            fail(new Error('The runtime identity changed. Download it again.'))
            return
          }
          const event = readBrowserDownloadCopyStreamEvent(response.result)
          if (
            event?.type === 'start' &&
            size === null &&
            event.size <= BROWSER_DOWNLOAD_COPY_MAX_BYTES
          ) {
            size = event.size
            stall.refresh()
          } else if (event?.type === 'end' && size !== null && written === size) {
            resolve(null)
          } else {
            fail(new Error('The server sent an unexpected download reply.'))
          }
        },
        onBinary: (frame) => {
          if (settled) {
            return
          }
          const expected =
            size === null ? 0 : Math.min(BROWSER_DOWNLOAD_COPY_FRAME_BYTES, size - received)
          if (
            frame[0] !== BROWSER_DOWNLOAD_COPY_FRAME_KIND ||
            expected === 0 ||
            frame.length !== expected + 1 ||
            received + expected - written > BROWSER_DOWNLOAD_COPY_WINDOW_BYTES
          ) {
            fail(new Error('The server sent an unexpected part of the download.'))
            return
          }
          received += expected
          const bytes = frame.subarray(1)
          stall.refresh()
          writes = writes.then(async () => {
            if (settled) {
              return
            }
            await writeDownloadBytes(file, bytes)
            if (!settled) {
              written += expected
              stall.refresh()
              sendAck()
            }
          })
          void writes.catch(fail)
        },
        onError: (error) => fail(error),
        onClose: onStopped
      },
      AbortSignal.any([signal, stopTransport.signal])
    ).then((opened) => {
      if (settled) {
        opened.close()
        return
      }
      subscription = opened
      if (written > 0) {
        sendAck()
      }
    }, fail)
  }
  const failure = await completed
  signal.removeEventListener('abort', onAbort)
  stopTransport.abort()
  subscription?.close()
  // An in-flight write still owns the handle, and its failure must outlive Cancel.
  const writeFailure = await writes.then(
    () => null,
    (error: unknown) => ({ error })
  )
  const result = failure && !isCancel(failure.error) ? failure : (writeFailure ?? failure)
  if (result) {
    throw result.error
  }
}
