import { randomUUID } from 'node:crypto'
import { link, open, rename, rm, stat, type FileHandle } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isENOENT } from '../filesystem-path-containment'

export function decodeDownloadedFileContent(content: string, encoding: 'utf8' | 'base64'): Buffer {
  return encoding === 'base64' ? Buffer.from(content, 'base64') : Buffer.from(content, 'utf8')
}

export function createSiblingTransferPath(destinationPath: string, suffix: string): string {
  // Why: promotion renames must stay on the destination volume, so transfer paths remain siblings.
  return join(dirname(destinationPath), `.${randomUUID()}.${suffix}`)
}

export async function cleanupLocalTransferPath(filePath: string | null): Promise<void> {
  if (!filePath) {
    return
  }
  await rm(filePath, { force: true }).catch(() => {})
}

export async function inspectDownloadDestination(
  destinationPath: string
): Promise<{ existed: boolean }> {
  try {
    const destinationStat = await stat(destinationPath)
    if (destinationStat.isDirectory()) {
      throw new Error('Cannot download to a directory')
    }
    return { existed: true }
  } catch (error) {
    if (isENOENT(error)) {
      return { existed: false }
    }
    throw error
  }
}

export async function promoteDownloadedFile(
  tempPath: string,
  destinationPath: string,
  destinationExisted: boolean
): Promise<void> {
  if (destinationExisted) {
    // The save dialog approved replacement. A single same-volume rename needs no rollback.
    await rename(tempPath, destinationPath)
    return
  }
  await promoteDownloadedFileWithoutOverwrite(tempPath, destinationPath)
}

const HARD_LINK_UNAVAILABLE = ['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV', 'EMLINK']
const PROMOTION_COPY_CHUNK_BYTES = 1024 * 1024

export async function promoteDownloadedFileWithoutOverwrite(
  tempPath: string,
  destinationPath: string,
  nextFreePath?: () => Promise<string>,
  signal?: AbortSignal
): Promise<string> {
  let target = destinationPath
  let hardLinks = true
  let collisions = 0
  while (collisions < 8) {
    signal?.throwIfAborted()
    try {
      await (hardLinks ? link(tempPath, target) : copyIntoNewFile(tempPath, target))
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? error.code : undefined
      if (hardLinks && typeof code === 'string' && HARD_LINK_UNAVAILABLE.includes(code)) {
        hardLinks = false
        continue
      }
      if (code !== 'EEXIST') {
        throw error
      }
      if (!nextFreePath) {
        throw new Error('Destination file appeared before download completed', { cause: error })
      }
      collisions += 1
      if (collisions < 8) {
        target = await nextFreePath()
      }
      continue
    }
    await cleanupLocalTransferPath(tempPath)
    return target
  }
  throw new Error('Could not choose a unique file name in Downloads.')
}

async function copyIntoNewFile(tempPath: string, destinationPath: string): Promise<void> {
  const source = await open(tempPath, 'r')
  try {
    const target = await open(destinationPath, 'wx')
    try {
      try {
        const buffer = Buffer.allocUnsafe(PROMOTION_COPY_CHUNK_BYTES)
        for (;;) {
          const { bytesRead } = await source.read(buffer, 0, buffer.length, null)
          if (bytesRead === 0) {
            break
          }
          await writeDownloadBytes(target, buffer.subarray(0, bytesRead))
        }
      } catch (error) {
        await target.close().catch(() => {})
        throw error
      }
      await syncAndCloseDownloadFile(target)
    } catch (error) {
      // The path may now name another app's file; never undo a claim by path.
      const reason = error instanceof Error ? error.message : String(error)
      throw new Error(
        `Saving to ${destinationPath} stopped partway (${reason}). An incomplete file may be left there.`,
        { cause: error }
      )
    }
  } finally {
    await source.close().catch(() => {})
  }
}

export async function writeDownloadBytes(
  file: FileHandle,
  bytes: Uint8Array,
  signal?: AbortSignal
): Promise<void> {
  for (let offset = 0; offset < bytes.length;) {
    signal?.throwIfAborted()
    const { bytesWritten } = await file.write(bytes, offset, bytes.length - offset)
    if (bytesWritten === 0) {
      throw new Error('Writing the downloaded file made no progress.')
    }
    offset += bytesWritten
  }
}

export async function syncAndCloseDownloadFile(file: FileHandle): Promise<void> {
  try {
    await file.sync()
  } catch (error) {
    await file.close().catch(() => {})
    throw error
  }
  await file.close()
}

export type DownloadFileResult = { canceled: true } | { canceled: false; destinationPath: string }

export const DOWNLOAD_SESSION_TTL_MS = 30 * 60 * 1000
