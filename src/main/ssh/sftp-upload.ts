import { lstat, readdir, realpath } from 'node:fs/promises'
import { isAbsolute, join as pathJoin, relative, sep } from 'node:path'
import { promisify } from 'node:util'
import type { SFTPWrapper } from 'ssh2'
import { createSshOperationAbortError } from './connection/ssh-exec-options'
import { SFTP_UPLOAD_IN_FLIGHT_BYTES, uploadFileWithWindow } from './sftp-file-upload'
import { latchLateSftpStreamErrors } from './sftp-stream-late-error'
import {
  createLinkedSshFileTransferSignal,
  raceSftpFileTransferWithAbort
} from './ssh-file-transfer-abort'

export { SFTP_UPLOAD_IN_FLIGHT_BYTES, uploadFile } from './sftp-file-upload'

export function mkdirSftp(
  sftp: SFTPWrapper,
  path: string,
  options?: { allowExisting?: boolean }
): Promise<void> {
  return new Promise((resolve, reject) => {
    sftp.mkdir(path, (err) => {
      // Why: SFTP status code 4 (SSH_FX_FAILURE) is a generic code that
      // OpenSSH returns for "already exists," but could also cover other
      // failures (e.g. permission denied on parent). We accept this ambiguity
      // because the next operation (write/recurse) will surface the real error.
      if (err && ((err as { code?: number }).code !== 4 || options?.allowExisting === false)) {
        reject(err)
      } else {
        resolve()
      }
    })
  })
}

/** ssh2 destroys the stream before it reports a failed WRITE, so only the write callback sees that error. */
function endAfterWrite(
  stream: ReturnType<SFTPWrapper['createWriteStream']>,
  contents: Buffer | string,
  onError: (err: Error) => void
): void {
  stream.write(contents, (err) => {
    if (err) {
      onError(err)
    }
  })
  stream.end()
}

export function uploadBuffer(
  sftp: SFTPWrapper,
  buffer: Buffer,
  remotePath: string,
  options?: { append?: boolean; exclusive?: boolean }
): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false
    const writeStream = sftp.createWriteStream(remotePath, {
      flags: options?.append ? 'a' : options?.exclusive ? 'wx' : 'w'
    })
    const lateErrors = latchLateSftpStreamErrors(writeStream, remotePath)

    const cleanupListeners = (): void => {
      lateErrors.markTransferSettled()
      writeStream.off('close', onClose)
      writeStream.off('error', onError)
    }
    const settle = (fn: typeof resolve | typeof reject, val?: unknown): void => {
      if (settled) {
        return
      }
      settled = true
      cleanupListeners()
      writeStream.destroy()
      fn(val as never)
    }
    const onClose = (): void => settle(resolve)
    const onError = (err: Error): void => settle(reject, err)

    writeStream.on('close', onClose)
    writeStream.on('error', onError)
    endAfterWrite(writeStream, buffer, onError)
  })
}

export function writeStringViaSftp(
  sftp: SFTPWrapper,
  remotePath: string,
  contents: string
): Promise<void> {
  return new Promise((resolve, reject) => {
    const ws = sftp.createWriteStream(remotePath)
    const lateErrors = latchLateSftpStreamErrors(ws, remotePath)
    let settled = false
    const cleanup = (): void => {
      lateErrors.markTransferSettled()
      sftp.removeListener('error', onError)
      ws.removeListener('close', onClose)
      ws.removeListener('error', onError)
    }
    const onClose = (): void => {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      resolve()
    }
    const onError = (err: Error): void => {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      reject(err)
    }
    // Why: prepend so a session error settles this write before a late-error swallower sees it.
    sftp.prependOnceListener('error', onError)
    ws.once('close', onClose)
    ws.once('error', onError)
    endAfterWrite(ws, contents, onError)
  })
}

export async function uploadDirectory(
  sftp: SFTPWrapper,
  localDir: string,
  remoteDir: string,
  root = localDir,
  options?: { exclusive?: boolean; signal?: AbortSignal; endSession?: () => void }
): Promise<void> {
  options?.signal?.throwIfAborted()
  const failure = new AbortController()
  const linked = createLinkedSshFileTransferSignal(
    options?.signal ? [options.signal, failure.signal] : [failure.signal]
  )
  const active = new Set<Promise<void>>()
  let reservedBytes = 0
  let capacityWaiter: (() => void) | undefined
  const wakeProducer = (): void => {
    const waiter = capacityWaiter
    capacityWaiter = undefined
    waiter?.()
  }
  linked.signal.addEventListener('abort', wakeProducer, { once: true })
  let firstError: Error | undefined
  let sessionClosed = false
  const onSessionClose = (): void => {
    sessionClosed = true
  }
  sftp.prependOnceListener('close', onSessionClose)
  const fail = (error: unknown): void => {
    if (!linked.signal.aborted) {
      firstError = error instanceof Error ? error : new Error(String(error))
      failure.abort(firstError)
    }
  }
  // Small files overlap their open/write/close round trips, bounded by one shared byte window.
  const upload = async (
    localPath: string,
    remotePath: string,
    size: number,
    rootRealPath: string
  ): Promise<void> => {
    const window = Math.min(SFTP_UPLOAD_IN_FLIGHT_BYTES, Math.max(64 * 1024, size))
    while (active.size >= 4 || reservedBytes + window > SFTP_UPLOAD_IN_FLIGHT_BYTES) {
      linked.signal.throwIfAborted()
      await new Promise<void>((resolve) => {
        capacityWaiter = resolve
      })
    }
    await assertLocalUploadPathInsideRoot(rootRealPath, localPath)
    linked.signal.throwIfAborted()
    reservedBytes += window
    const transfer = uploadFileWithWindow(sftp, localPath, remotePath, window, {
      exclusive: options?.exclusive,
      signal: linked.signal
    })
      .catch(fail)
      .finally(() => {
        reservedBytes -= window
        active.delete(transfer)
        wakeProducer()
      })
    active.add(transfer)
  }
  const run = (async (): Promise<void> => {
    try {
      // Why resolve the root: entries are compared by realpath, so a root under a symlink, junction or
      // Windows 8.3 short name (RUNNER~1 in TEMP) would otherwise reject every entry as escaped.
      const rootRealPath = await realpath(root)
      await uploadDirectoryWithinRoot(sftp, localDir, remoteDir, rootRealPath, {
        ...options,
        signal: linked.signal,
        upload: (localPath, remotePath, size) => upload(localPath, remotePath, size, rootRealPath)
      })
    } catch (error) {
      fail(error)
    }
    await Promise.all(active)
    linked.signal.throwIfAborted()
  })()
  try {
    await raceSftpFileTransferWithAbort(
      run,
      linked.signal,
      (onClose) => {
        if (sessionClosed) {
          onClose()
        } else {
          sftp.once('close', onClose)
        }
        if (options?.endSession) {
          options.endSession()
        } else {
          sftp.end()
        }
        return () => sftp.removeListener('close', onClose)
      },
      () => firstError ?? createSshOperationAbortError()
    )
  } finally {
    sftp.removeListener('close', onSessionClose)
    linked.signal.removeEventListener('abort', wakeProducer)
    wakeProducer()
    linked.dispose()
  }
}

async function uploadDirectoryWithinRoot(
  sftp: SFTPWrapper,
  localDir: string,
  remoteDir: string,
  rootRealPath: string,
  options: {
    exclusive?: boolean
    signal: AbortSignal
    upload: (localPath: string, remotePath: string, size: number) => Promise<void>
  }
): Promise<void> {
  options.signal.throwIfAborted()
  await assertLocalUploadPathInsideRoot(rootRealPath, localDir)
  const entries = await readdir(localDir, { withFileTypes: true })
  for (const entry of entries) {
    options.signal.throwIfAborted()
    const localPath = pathJoin(localDir, entry.name)
    const remotePath = `${remoteDir}/${entry.name}`
    await assertLocalUploadPathInsideRoot(rootRealPath, localPath)
    const statResult = await lstat(localPath)
    options.signal.throwIfAborted()

    // Why: skip symlinks and special files (sockets, FIFOs, devices) to
    // prevent following symlinks that could exfiltrate local files to the
    // remote. The caller's pre-scan catches symlinks up-front, but this
    // guard closes the TOCTOU gap if one is created between scan and upload.
    if (statResult.isSymbolicLink() || (!statResult.isFile() && !statResult.isDirectory())) {
      continue
    }

    if (statResult.isDirectory()) {
      await mkdirSftp(sftp, remotePath, { allowExisting: !options?.exclusive })
      await uploadDirectoryWithinRoot(sftp, localPath, remotePath, rootRealPath, options)
    } else {
      await options.upload(localPath, remotePath, statResult.size)
    }
  }
}

export async function removeDirectorySftp(sftp: SFTPWrapper, remoteDir: string): Promise<void> {
  const entries = (await promisify(sftp.readdir.bind(sftp))(remoteDir)) ?? []
  const normalizedRemoteDir = remoteDir.replace(/\/+$/, '')
  for (const entry of entries) {
    if (entry.filename === '.' || entry.filename === '..') {
      continue
    }
    const childPath = `${normalizedRemoteDir}/${entry.filename}`
    await (entry.attrs?.isDirectory?.()
      ? removeDirectorySftp(sftp, childPath)
      : promisify(sftp.unlink.bind(sftp))(childPath))
  }
  await promisify(sftp.rmdir.bind(sftp))(remoteDir)
}

async function assertLocalUploadPathInsideRoot(
  rootRealPath: string,
  candidatePath: string
): Promise<void> {
  const candidateRealPath = await realpath(candidatePath)
  const relativeToRoot = relative(rootRealPath, candidateRealPath)
  if (
    relativeToRoot !== '' &&
    (relativeToRoot === '..' || relativeToRoot.startsWith(`..${sep}`) || isAbsolute(relativeToRoot))
  ) {
    throw new Error(`Path escaped upload root: ${candidatePath}`)
  }
}
