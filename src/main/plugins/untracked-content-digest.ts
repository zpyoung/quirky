import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, readlink } from 'node:fs/promises'
import { join } from 'node:path'
import { gitExecFileAsync } from '../git/runner'

const MAX_UNTRACKED_FILES = 10_000
const MAX_UNTRACKED_BYTES = 256 * 1024 * 1024

export async function listUntrackedPaths(cwd: string, timeout: number): Promise<string[]> {
  const listed = await gitExecFileAsync(['ls-files', '--others', '--exclude-standard', '-z'], {
    cwd,
    timeout
  })
  return listed.stdout.split('\0').filter(Boolean)
}

/** Digests untracked, non-ignored content; null when it is too large or unreadable to compare. */
export async function untrackedContentDigest(cwd: string, timeout: number): Promise<string | null> {
  const paths = await listUntrackedPaths(cwd, timeout)
  if (paths.length > MAX_UNTRACKED_FILES) {
    return null
  }
  const digest = createHash('sha256')
  let remaining = MAX_UNTRACKED_BYTES
  for (const path of paths) {
    const file = join(cwd, path)
    const stats = await lstat(file)
    digest.update(`${path}\0${stats.mode}\0`)
    // A link is its target text; following it could read outside the workspace.
    if (stats.isSymbolicLink()) {
      digest.update(await readlink(file))
    } else if (stats.isFile() && stats.size <= remaining) {
      // O_NONBLOCK keeps a file swapped for a pipe from hanging the check.
      const handle = await open(
        file,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
      )
      for await (const chunk of handle.createReadStream()) {
        remaining -= chunk.length
        if (remaining < 0) {
          return null
        }
        digest.update(chunk)
      }
    } else {
      return null
    }
    digest.update('\0')
  }
  return digest.digest('hex')
}
