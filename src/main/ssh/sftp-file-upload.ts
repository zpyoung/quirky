import { constants } from 'node:fs'
import type { ReadStream } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { finished } from 'node:stream/promises'
import type { SFTPWrapper } from 'ssh2'
import { latchLateSftpStreamErrors, type SftpStreamErrorLatch } from './sftp-stream-late-error'
import { sftpSessionClosedError } from './ssh-file-transfer-abort'

// Why: ssh2's WriteStream waits for each chunk's ack before writing the next, so an upload moves
// one chunk per round trip. Buffering this much lets its _writev keep that many bytes of WRITE
// requests in flight, as fastPut's default 64 x 32 KiB does.
export const SFTP_UPLOAD_IN_FLIGHT_BYTES = 2 * 1024 * 1024

/**
 * Why: on a dead connection ssh2's write stream waits on a CLOSE reply that never comes; settle on
 * the session's close so the local file handle is closed, not left to garbage collection.
 */
function watchSessionClose(sftp: SFTPWrapper): { closed: Promise<'closed'>; release: () => void } {
  let onClose: () => void = () => {}
  const closed = new Promise<'closed'>((resolve) => {
    onClose = () => resolve('closed')
  })
  sftp.once('close', onClose)
  return { closed, release: () => sftp.removeListener('close', onClose) }
}

export async function uploadFile(
  sftp: SFTPWrapper,
  localPath: string,
  remotePath: string,
  options?: { exclusive?: boolean; signal?: AbortSignal }
): Promise<void> {
  await uploadFileWithWindow(sftp, localPath, remotePath, SFTP_UPLOAD_IN_FLIGHT_BYTES, options)
}

export async function uploadFileWithWindow(
  sftp: SFTPWrapper,
  localPath: string,
  remotePath: string,
  highWaterMark: number,
  options?: { exclusive?: boolean; signal?: AbortSignal }
): Promise<void> {
  const handle = await open(localPath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  let handleClose: Promise<void> | undefined
  let readStream: ReadStream | undefined
  let writeStream: ReturnType<SFTPWrapper['createWriteStream']> | undefined
  let writeStreamErrors: SftpStreamErrorLatch | undefined
  // Why: closing the handle ends the read stream without an error, so its 'Premature close' hides the real cause
  let transferFailure: unknown
  const sessionClosed = watchSessionClose(sftp)
  const closeHandle = (): Promise<void> => {
    handleClose ??= handle.close()
    return handleClose
  }
  try {
    options?.signal?.throwIfAborted()
    const statResult = await lstat(localPath)
    if (statResult.isSymbolicLink() || !statResult.isFile()) {
      throw new Error(`Unsupported upload source: ${localPath}`)
    }
    const openedStat = await handle.stat()
    if (
      !openedStat.isFile() ||
      openedStat.size !== statResult.size ||
      (statResult.ino !== 0 && openedStat.ino !== 0 && openedStat.ino !== statResult.ino) ||
      (statResult.dev !== 0 && openedStat.dev !== 0 && openedStat.dev !== statResult.dev)
    ) {
      throw new Error(`File changed during upload: ${localPath}`)
    }
    // Why: rejected local sources must not leave an empty remote file.
    options?.signal?.throwIfAborted()
    writeStream = sftp.createWriteStream(remotePath, {
      flags: options?.exclusive ? 'wx' : 'w',
      highWaterMark
    })
    // Why: the OPEN reply can land after this transfer settles; without a listener that
    // outlives it, ssh2 throws it synchronously into the socket handler (#15479).
    writeStreamErrors = latchLateSftpStreamErrors(writeStream, remotePath)
    readStream = handle.createReadStream({ autoClose: false })
    // Why: `finished` drops its listeners once the read ends; an abort (a quit's disconnect) that
    // destroys the ended stream with the signal's reason would then emit an unhandled 'error' that
    // takes main down mid-shutdown. The transfer's outcome is read from `finished`, not from here.
    readStream.on('error', () => {})
    const abortTransfer = (): void => {
      const reason =
        options?.signal?.reason instanceof Error
          ? options.signal.reason
          : Object.assign(new Error('Upload aborted'), { name: 'AbortError' })
      transferFailure ??= reason
      // Why: destroying the stream closes the handle; a later close() resolves before the fd shuts
      void closeHandle().catch(() => {})
      readStream?.destroy(reason)
      writeStream?.destroy()
    }
    options?.signal?.addEventListener('abort', abortTransfer, { once: true })
    if (options?.signal?.aborted) {
      abortTransfer()
    }
    try {
      const readDone = finished(readStream, { cleanup: true }).catch((error: unknown) => {
        transferFailure ??= error
        writeStream?.destroy()
        throw error
      })
      const writeDone = finished(writeStream, { cleanup: true }).catch((error: unknown) => {
        transferFailure ??= error
        void closeHandle().catch(() => {})
        readStream?.destroy(error instanceof Error ? error : undefined)
        throw error
      })
      readStream.pipe(writeStream)
      const results = await Promise.race([
        Promise.allSettled([readDone, writeDone]),
        sessionClosed.closed
      ])
      if (results === 'closed') {
        throw sftpSessionClosedError()
      }
      const failure = results.find((result) => result.status === 'rejected')
      if (failure?.status === 'rejected') {
        throw transferFailure ?? failure.reason
      }
    } finally {
      options?.signal?.removeEventListener('abort', abortTransfer)
    }
  } finally {
    sessionClosed.release()
    writeStreamErrors?.markTransferSettled()
    const localClose = closeHandle()
    readStream?.destroy()
    writeStream?.destroy()
    await localClose
  }
}
