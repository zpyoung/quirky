import { createHash } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { digestOf } from './run-records-v1.ts'

/** Marks an entry that is neither a file nor a folder, such as a link that could point outside. */
export const NOT_A_FILE = 'not-a-file'

/** The SHA-256 of every file below `root`, keyed by its relative path with forward slashes. */
export async function fileDigests(root) {
  const entries = await readdir(root, { recursive: true, withFileTypes: true })
  const digests = await Promise.all(
    entries
      .filter((entry) => !entry.isDirectory())
      .map(async (entry) => {
        const file = path.join(entry.parentPath, entry.name)
        const digest = entry.isFile()
          ? createHash('sha256')
              .update(await readFile(file))
              .digest('hex')
          : NOT_A_FILE
        return [path.relative(root, file).split(path.sep).join('/'), digest]
      })
  )
  return new Map(digests.toSorted(([left], [right]) => (left < right ? -1 : 1)))
}

export async function folderDigest(root) {
  return digestOf([...(await fileDigests(root))])
}
