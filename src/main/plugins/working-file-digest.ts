import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, readlink } from 'node:fs/promises'
import { join } from 'node:path'

/** Digests the files' contents and modes, or says why they can't be compared. A missing file throws. */
export async function digestWorkingFiles(
  root: string,
  paths: readonly string[],
  maxBytes: number
): Promise<{ digest: string } | { digest: null; reason: 'too_large' | 'unreadable' }> {
  const digest = createHash('sha256')
  let remaining = maxBytes
  for (const path of paths) {
    const file = join(root, path)
    const stats = await lstat(file)
    digest.update(`${path}\0${stats.mode}\0`)
    // A link is its target text; following it could read outside the workspace.
    if (stats.isSymbolicLink()) {
      digest.update(await readlink(file))
    } else if (!stats.isFile()) {
      return { digest: null, reason: 'unreadable' }
    } else if (stats.size > remaining) {
      return { digest: null, reason: 'too_large' }
    } else {
      // O_NONBLOCK keeps a file swapped for a pipe from hanging the check.
      const handle = await open(
        file,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
      )
      for await (const chunk of handle.createReadStream()) {
        remaining -= chunk.length
        if (remaining < 0) {
          return { digest: null, reason: 'too_large' }
        }
        digest.update(chunk)
      }
    }
    digest.update('\0')
  }
  return { digest: digest.digest('hex') }
}
