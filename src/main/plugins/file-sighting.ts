import { createHash } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { z } from 'zod'
import { snapshotWorkspaceId } from '../../shared/plugins/execution-snapshots'
import type { FileItem } from '../../shared/plugins/file-references'
import { readContainedSource, sourceDirectoryCheck } from './contained-source-file'
import { sealedHandles, type SealedHandles } from './sealed-handle'
import { sourcePathExclusion } from './source-path-exclusion'

const checkedOut = z.strictObject({
  /** The branch, or the commit itself while no branch is checked out. */
  ref: z.string(),
  commit: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
})
const fileSighting = z.strictObject({
  /** Null for an item outside the project. */
  workspaceId: snapshotWorkspaceId.nullable(),
  /** Stays with an item through a rename. Null where the disk doesn't record when it was made. */
  identity: z.string().nullable(),
  bytes: z.string(),
  /** Null for a folder, and for a file too large to read. */
  revision: z.string().nullable(),
  checkedOut: checkedOut.nullable(),
  /** Which place that may hold secrets it was seen at. Null for any other place. */
  secretPlace: z.string().nullable()
})
export type CheckedOut = z.infer<typeof checkedOut>
export type FileSighting = z.infer<typeof fileSighting>

/** Remembers what stood at a place, sealed because an inode and a branch are the host's business. */
export type FileSightings = SealedHandles<FileSighting>

export const fileSightings = (keyFile: string): FileSightings =>
  sealedHandles(keyFile, 'file-sighting', fileSighting)

/** An inode alone can be given to a new file, so it only counts together with when it was made. */
export async function identityAt(
  path: string
): Promise<{ identity: string | null; bytes: string }> {
  const { ino, birthtimeNs, size } = await lstat(path, { bigint: true })
  return { identity: birthtimeNs > 0n ? `${ino}:${birthtimeNs}` : null, bytes: String(size) }
}

/** Of the path, so that a long one still fits in a sealed handle. */
export const secretPlaceAt = (path: string): string | null =>
  sourcePathExclusion(path) === 'secret' ? createHash('sha256').update(path).digest('hex') : null

export async function sight(
  path: string,
  item: FileItem,
  from: Pick<FileSighting, 'workspaceId' | 'checkedOut' | 'secretPlace'>,
  signal: AbortSignal
): Promise<FileSighting> {
  const real = await realpath(path)
  const { identity, bytes } = await identityAt(real)
  if (item === 'folder') {
    return { ...from, identity, bytes: '0', revision: null }
  }
  const folder = dirname(real)
  const read = await readContainedSource(
    folder,
    basename(real),
    sourceDirectoryCheck(folder),
    signal
  )
  // The file was swapped during the read when these differ, so neither half describes one item.
  if (identity !== (await identityAt(join(folder, basename(real)))).identity) {
    throw new Error('file_changed')
  }
  return read.kind === 'file'
    ? {
        ...from,
        identity,
        bytes: String(read.bytes.length),
        revision: createHash('sha256').update(read.bytes).digest('hex')
      }
    : { ...from, identity, bytes, revision: null }
}

export const isSameItem = (known: FileSighting, now: Pick<FileSighting, 'identity'>) =>
  known.identity !== null && known.identity === now.identity

/** Whether anything shows that the item is not as it was. */
export function hasChanged(known: FileSighting, now: FileSighting): boolean {
  // Comparing two places would tell a plugin whether a file that it chose equals a secret one.
  if (known.secretPlace !== now.secretPlace && !isSameItem(known, now)) {
    return true
  }
  if (known.revision !== null && now.revision !== null) {
    return known.revision !== now.revision
  }
  if (known.bytes !== now.bytes) {
    return true
  }
  // Each checkout has its own copy, so only the contents can be compared between two of them.
  return (
    known.workspaceId === now.workspaceId &&
    known.identity !== null &&
    now.identity !== null &&
    known.identity !== now.identity
  )
}
