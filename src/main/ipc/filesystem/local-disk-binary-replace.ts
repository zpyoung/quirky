import { createHash, randomUUID } from 'node:crypto'
import { chmod, constants, copyFile, lstat, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { FILE_WRITE_OK, type FileWriteResult } from '../../../shared/file-write-disk-precondition'
import { isENOENT } from '../filesystem-path-containment'
import { openLocalRegularFile } from './local-regular-file-read'
import { runSerializedLocalFileWrite } from './local-disk-write-precondition'

const changed: FileWriteResult = { ok: false, diskConflict: 'changed' }

/** Replace existing bytes atomically, only when disk still matches the loaded document. */
export async function replaceLocalBytesIfUnchanged(
  path: string,
  stagedPath: string,
  expectedSha256: string
): Promise<FileWriteResult> {
  return runSerializedLocalFileWrite(
    path,
    async () => {
      try {
        const { handle, stats } = await openLocalRegularFile(path)
        try {
          // An atomic replacement cannot preserve other names of the same inode.
          if (stats.nlink !== 1) {
            return changed
          }
          const hash = createHash('sha256')
          for await (const chunk of handle.createReadStream({
            autoClose: false,
            end: Math.max(0, stats.size - 1)
          })) {
            hash.update(chunk)
          }
          if (hash.digest('hex') !== expectedSha256) {
            return changed
          }
          const temporary = join(dirname(path), `.quirky-save-${randomUUID()}.tmp`)
          await copyFile(stagedPath, temporary, constants.COPYFILE_EXCL)
          try {
            await chmod(temporary, stats.mode & 0o777)
            const current = await lstat(path)
            if (
              !current.isFile() ||
              current.dev !== stats.dev ||
              current.ino !== stats.ino ||
              current.nlink !== stats.nlink ||
              current.size !== stats.size ||
              current.mtimeMs !== stats.mtimeMs ||
              current.ctimeMs !== stats.ctimeMs
            ) {
              return changed
            }
            await rename(temporary, path)
            return FILE_WRITE_OK
          } finally {
            await rm(temporary, { force: true })
          }
        } finally {
          await handle.close()
        }
      } catch (error) {
        if (isENOENT(error)) {
          return { ok: false, diskConflict: 'missing' }
        }
        throw error
      }
    },
    () => changed
  )
}
