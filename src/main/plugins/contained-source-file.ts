import { constants, type BigIntStats } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { posix } from 'node:path'
import {
  NodeFileReadTooLargeError,
  readNodeFileHandleWithinLimit
} from '../../shared/node-bounded-file-reader'
import { SOURCE_SNAPSHOT_LIMITS } from '../../shared/plugins/source-snapshots'
import { isDefinitiveAbsence } from '../../shared/definitive-filesystem-absence'
import { filesystemErrorCode } from '../fork-heimdall/filesystem-error-code'

type DirectoryState = 'directory' | 'missing' | 'link'
export type SourceDirectoryCheck = (relativeDirectory: string) => Promise<DirectoryState>

export type ContainedSourceRead =
  | { kind: 'file'; bytes: Buffer; signature: string }
  | { kind: 'absent' | 'link' | 'unsupported' | 'oversized' | 'changed' | 'unreadable' }

function parentOf(relativePath: string): string {
  const parent = posix.dirname(relativePath)
  return parent === '.' ? '' : parent
}

/**
 * Checks that every folder on the way to a file is a real folder, never a link. Answers are kept
 * for one pass only, so a later pass sees a folder that was swapped for a link meanwhile.
 */
export function sourceDirectoryCheck(root: string): SourceDirectoryCheck {
  const known = new Map<string, Promise<DirectoryState>>()
  const inspect = async (directory: string): Promise<DirectoryState> => {
    if (directory !== '') {
      const parent = await check(parentOf(directory))
      if (parent !== 'directory') {
        return parent
      }
    }
    try {
      return (await lstat(posix.join(root, directory))).isDirectory() ? 'directory' : 'link'
    } catch (error) {
      return isDefinitiveAbsence(error) ? 'missing' : 'link'
    }
  }
  const check: SourceDirectoryCheck = (directory) => {
    const answered = known.get(directory)
    if (answered) {
      return answered
    }
    const answer = inspect(directory)
    known.set(directory, answer)
    return answer
  }
  return check
}

function fileSignature(stats: BigIntStats): string {
  return [stats.dev, stats.ino, stats.size, stats.mtimeNs, stats.ctimeNs].join(':')
}

/** Which file a signature is of, whatever it held, and when it last changed. */
export function readFileSignature(signature: string): { file: string; changedAtMs: number } {
  const [device, inode, , , changedAtNs] = signature.split(':')
  return { file: `${device}:${inode}`, changedAtMs: Number(changedAtNs) / 1e6 }
}

/** Reads one file under `root` without following a link, or says why it cannot. */
export async function readContainedSource(
  root: string,
  relativePath: string,
  checkDirectory: SourceDirectoryCheck,
  signal: AbortSignal,
  limit: number = SOURCE_SNAPSHOT_LIMITS.fileBytes
): Promise<ContainedSourceRead> {
  const path = posix.join(root, relativePath)
  try {
    const parent = await checkDirectory(parentOf(relativePath))
    if (parent !== 'directory') {
      return { kind: parent === 'missing' ? 'absent' : 'link' }
    }
    const listed = await lstat(path, { bigint: true })
    if (listed.isSymbolicLink()) {
      return { kind: 'link' }
    }
    if (!listed.isFile()) {
      return { kind: 'unsupported' }
    }
    if (listed.size > BigInt(limit)) {
      return { kind: 'oversized' }
    }
    // O_NONBLOCK keeps a file swapped for a pipe from hanging the read.
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const signature = fileSignature(await file.stat({ bigint: true }))
      if (signature !== fileSignature(listed)) {
        return { kind: 'changed' }
      }
      const { buffer } = await readNodeFileHandleWithinLimit(file, limit, {
        regularFileOnly: true,
        signal
      })
      return signature === fileSignature(await file.stat({ bigint: true }))
        ? { kind: 'file', bytes: buffer, signature }
        : { kind: 'changed' }
    } finally {
      await file.close()
    }
  } catch (error) {
    signal.throwIfAborted()
    if (isDefinitiveAbsence(error)) {
      return { kind: 'absent' }
    }
    if (error instanceof NodeFileReadTooLargeError) {
      return { kind: 'oversized' }
    }
    return { kind: filesystemErrorCode(error) === 'ELOOP' ? 'link' : 'unreadable' }
  }
}

/** Whether the bytes read earlier still belong to the file that stands at this path now. */
export async function isSameContainedSource(
  root: string,
  relativePath: string,
  signature: string,
  checkDirectory: SourceDirectoryCheck
): Promise<boolean> {
  if ((await checkDirectory(parentOf(relativePath))) !== 'directory') {
    return false
  }
  return lstat(posix.join(root, relativePath), { bigint: true }).then(
    (stats) => fileSignature(stats) === signature,
    () => false
  )
}
