import { lstat, rmdir, unlink } from 'node:fs/promises'
import { basename } from 'node:path'
import { type FileWriteResult, FILE_WRITE_OK } from '../../../shared/file-write-disk-precondition'
import { initialContentForNewFile } from '../../../shared/new-ipynb-content'
import { isENOENT } from '../filesystem-path-containment'
import { runSerializedLocalFileWrite } from './local-disk-write-precondition'
import {
  FileTooLargeError,
  openLocalRegularFile,
  readLocalFileBounded
} from './local-regular-file-read'

const pathChanged: FileWriteResult = { ok: false, diskConflict: 'changed' }

/** Undo a create only if the file still matches its template or the directory is still empty. */
export async function undoCreatedLocalPath(
  path: string,
  kind: 'file' | 'directory'
): Promise<FileWriteResult> {
  return runSerializedLocalFileWrite(
    path,
    async () => {
      try {
        if (kind === 'directory') {
          // rmdir checks emptiness at removal, so a newly added child is never deleted.
          await rmdir(path)
          return FILE_WRITE_OK
        }
        const expected = Buffer.from(initialContentForNewFile(basename(path)), 'utf8')
        const entry = await lstat(path)
        if (!entry.isFile() || entry.size !== expected.length) {
          return pathChanged
        }
        const { handle, stats } = await openLocalRegularFile(path)
        try {
          if (
            stats.size !== expected.length ||
            stats.dev !== entry.dev ||
            stats.ino !== entry.ino
          ) {
            return pathChanged
          }
          const contents = await readLocalFileBounded(handle, expected.length, stats.size)
          if (!contents.equals(expected)) {
            return pathChanged
          }
          const current = await lstat(path)
          if (
            !current.isFile() ||
            current.dev !== stats.dev ||
            current.ino !== stats.ino ||
            current.mtimeMs !== stats.mtimeMs ||
            current.ctimeMs !== stats.ctimeMs
          ) {
            return pathChanged
          }
          await unlink(path)
          return FILE_WRITE_OK
        } finally {
          await handle.close()
        }
      } catch (error) {
        if (isENOENT(error)) {
          return FILE_WRITE_OK
        }
        if (error instanceof FileTooLargeError) {
          return pathChanged
        }
        if (
          error instanceof Error &&
          'code' in error &&
          (error.code === 'ENOTEMPTY' ||
            error.code === 'EEXIST' ||
            error.code === 'ENOTDIR' ||
            error.code === 'ELOOP')
        ) {
          return pathChanged
        }
        throw error
      }
    },
    () => pathChanged
  )
}
