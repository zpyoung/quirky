import { randomUUID } from 'node:crypto'
import { link, open, rename, rm, stat } from 'node:fs/promises'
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

const HARD_LINK_UNSUPPORTED = ['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV']
const COPY_CHUNK_BYTES = 256 * 1024

async function copyIntoNewDestination(tempPath: string, destinationPath: string): Promise<void> {
  const source = await open(tempPath, 'r')
  try {
    const destination = await open(destinationPath, 'wx')
    try {
      try {
        const buffer = Buffer.allocUnsafe(COPY_CHUNK_BYTES)
        for (;;) {
          const { bytesRead } = await source.read(buffer)
          if (bytesRead === 0) {
            break
          }
          await destination.writeFile(buffer.subarray(0, bytesRead))
        }
      } catch (error) {
        await destination.close().catch(() => {})
        throw error
      }
      await destination.close()
    } catch (error) {
      // Never unlink or rename this path on failure: another app can replace it during the copy.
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

  try {
    try {
      await link(tempPath, destinationPath)
    } catch (error) {
      // Exclusive create is the only fallback that cannot clobber a new destination.
      if (
        error instanceof Error &&
        'code' in error &&
        typeof error.code === 'string' &&
        HARD_LINK_UNSUPPORTED.includes(error.code)
      ) {
        await copyIntoNewDestination(tempPath, destinationPath)
      } else {
        throw error
      }
    }
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
      throw new Error('Destination file appeared before download completed', { cause: error })
    }
    throw error
  }
  await cleanupLocalTransferPath(tempPath)
}

export type DownloadFileResult = { canceled: true } | { canceled: false; destinationPath: string }

export const DOWNLOAD_SESSION_TTL_MS = 30 * 60 * 1000
