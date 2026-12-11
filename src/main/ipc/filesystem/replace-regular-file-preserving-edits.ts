import { link, lstat, mkdtemp, rename, rm, rmdir, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { syncDirectoryDurablySync, writeTempFileDurable } from '../../durable-file-write'
import { runSerializedLocalFileWrite } from './local-disk-write-precondition'
import { openLocalRegularFile, readLocalFileBounded } from './local-regular-file-read'

export type RegularFileSnapshot = { bytes: Buffer; mode: number; dev: number; ino: number }

type Result = {
  published: boolean
  /** Private directory still holding the displaced inode. */
  recoveryDirectory?: string
}

export async function snapshotSingleLinkFile(
  path: string,
  maximumBytes: number
): Promise<RegularFileSnapshot> {
  const lexical = await lstat(path)
  if (!lexical.isFile() || lexical.nlink !== 1) {
    throw new Error('Expected a regular file with no other links.')
  }
  const { handle, stats } = await openLocalRegularFile(path)
  try {
    if (stats.dev !== lexical.dev || stats.ino !== lexical.ino || stats.nlink !== 1) {
      throw new Error('The file changed while it was being read.')
    }
    return {
      bytes: await readLocalFileBounded(handle, maximumBytes, stats.size),
      mode: stats.mode & 0o777,
      dev: stats.dev,
      ino: stats.ino
    }
  } finally {
    await handle.close()
  }
}

function anotherWriterWon(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'EEXIST'
}

/** An editor with an open descriptor may save after we publish; never unlink its original inode. */
export async function replaceRegularFilePreservingEdits(input: {
  path: string
  expected: RegularFileSnapshot
  contents: string | Buffer
  maximumBytes: number
  recoveryPrefix: string
  recoveryParent?: string
  beforePublish?: () => Promise<boolean>
}): Promise<Result> {
  return runSerializedLocalFileWrite(
    input.path,
    async () => {
      const parent = dirname(input.path)
      const parentIdentity = await stat(parent, { bigint: true })
      if (!parentIdentity.isDirectory() || parentIdentity.ino === 0n) {
        return { published: false }
      }
      const parentMatches = async () => {
        const current = await stat(parent, { bigint: true })
        return (
          current.isDirectory() &&
          current.dev === parentIdentity.dev &&
          current.ino === parentIdentity.ino
        )
      }
      const recovery = await mkdtemp(join(input.recoveryParent ?? parent, input.recoveryPrefix))
      const original = join(recovery, 'original')
      const replacement = join(recovery, 'replacement')
      const probe = join(parent, `${basename(recovery)}.probe`)
      let displaced = false
      let published = false
      let occupied = false
      try {
        await writeTempFileDurable(replacement, input.contents, input.expected.mode)
        if (!(await parentMatches())) {
          return { published: false }
        }
        // Verify exclusive publication on the target filesystem before detaching the original.
        await link(replacement, probe)
        await rm(probe)
        const lexical = await lstat(input.path)
        if (
          !lexical.isFile() ||
          lexical.nlink !== 1 ||
          lexical.dev !== input.expected.dev ||
          lexical.ino !== input.expected.ino ||
          !(await parentMatches())
        ) {
          return { published: false }
        }
        await rename(input.path, original)
        displaced = true
        syncDirectoryDurablySync(recovery)
        syncDirectoryDurablySync(parent)
        if (!input.beforePublish || (await input.beforePublish())) {
          const current = await snapshotSingleLinkFile(original, input.maximumBytes)
          if (
            current.dev === input.expected.dev &&
            current.ino === input.expected.ino &&
            current.mode === input.expected.mode &&
            current.bytes.equals(input.expected.bytes) &&
            (await parentMatches())
          ) {
            try {
              await link(replacement, input.path)
              published = true
              syncDirectoryDurablySync(parent)
            } catch (error) {
              occupied = anotherWriterWon(error)
            }
          }
        }
      } catch {
        // Only the detached original, not a re-read of the public path, may be restored.
      } finally {
        if (displaced && !published && !occupied) {
          try {
            if (await parentMatches()) {
              await link(original, input.path)
              syncDirectoryDurablySync(parent)
              await rm(original)
              displaced = false
            }
          } catch {
            // Keep both versions if another writer already published or the restore could not settle.
          }
        }
        await rm(replacement, { force: true }).catch(() => undefined)
        if (!displaced) {
          await rmdir(recovery).catch(() => undefined)
        }
      }
      return displaced ? { published, recoveryDirectory: recovery } : { published }
    },
    () => ({ published: false })
  )
}

export async function createRegularFileIfAbsent(
  path: string,
  contents: string,
  mode: number
): Promise<boolean> {
  const parent = dirname(path)
  const staging = await mkdtemp(join(parent, '.quirky-publish-'))
  const prepared = join(staging, 'contents')
  try {
    await writeTempFileDurable(prepared, contents, mode)
    await link(prepared, path)
    syncDirectoryDurablySync(parent)
    return true
  } catch (error) {
    if (anotherWriterWon(error)) {
      return false
    }
    throw error
  } finally {
    await rm(prepared, { force: true })
    await rmdir(staging)
  }
}
