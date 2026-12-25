import type { Stats } from 'node:fs'
import { lstat, realpath, stat } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { isDefinitiveAbsence } from '../../shared/definitive-filesystem-absence'
import type { FileItem, FileReferenceInspection } from '../../shared/plugins/file-references'
import { sourceRelativePath } from '../../shared/plugins/source-snapshots'
import { filesystemErrorCode } from '../fork-heimdall/filesystem-error-code'
import { getExternalVolumeRoot } from '../ipc/external-volume-mounts'
import { isDescendantOrEqual } from '../ipc/filesystem-path-containment'
import { readContainedSource, sourceDirectoryCheck } from './contained-source-file'
import type { ExternalFile } from './external-file-handle'
import { sourcePathExclusion } from './source-path-exclusion'
import { sourceLines } from './source-text-range'

type Refusal = Pick<FileReferenceInspection, 'state' | 'reason'>
type Found = {
  item: FileItem
  /** Where it really is. It never leaves this host. */
  realPath: string
  /** The same place from the workspace's own root, with `.` for the root itself. */
  path: string
}
export type Located = { found: Found } | { refusal: Refusal }

const MISSING = { refusal: { state: 'missing' } } as const
const OFFLINE = { refusal: { state: 'offline' } } as const
const OUTSIDE = { refusal: { state: 'changed', reason: 'outside' } } as const
const REPLACED = { refusal: { state: 'changed', reason: 'replaced' } } as const

/** Only a definite absence counts as missing. A path on an ejected disk is not gone. */
async function refusalOf(path: string, error: unknown): Promise<{ refusal: Refusal }> {
  if (filesystemErrorCode(error) === 'ELOOP') {
    return OUTSIDE
  }
  if (!isDefinitiveAbsence(error)) {
    return OFFLINE
  }
  const volume = getExternalVolumeRoot(path)
  return volume && !(await stat(volume).catch(() => null)) ? OFFLINE : MISSING
}

const itemOf = (stats: Stats): FileItem | null =>
  stats.isFile() ? 'file' : stats.isDirectory() ? 'folder' : null

export async function externalFileAt(path: string): Promise<ExternalFile | null> {
  const real = await realpath(path)
  const stats = await lstat(real)
  const item = itemOf(stats)
  return item && { path: real, item, ...(item === 'folder' ? { inode: String(stats.ino) } : {}) }
}

/** The item the owner chose, and nothing that took its place since. */
export async function locateExternal(chosen: ExternalFile): Promise<Located> {
  try {
    const now = await externalFileAt(chosen.path)
    return now?.path === chosen.path && now.item === chosen.item && now.inode === chosen.inode
      ? { found: { item: now.item, realPath: now.path, path: '.' } }
      : REPLACED
  } catch (error) {
    return refusalOf(chosen.path, error)
  }
}

/** Follows links, then refuses a place that isn't inside the workspace. */
export async function locateInWorkspace(root: string, path: string): Promise<Located> {
  if (path !== '.' && !sourceRelativePath.safeParse(path).success) {
    return MISSING
  }
  let realRoot: string
  try {
    realRoot = await realpath(root)
  } catch (error) {
    const { refusal } = await refusalOf(root, error)
    return refusal.state === 'missing'
      ? { refusal: { ...refusal, reason: 'workspace' } }
      : { refusal }
  }
  try {
    const realPath = await realpath(join(realRoot, path))
    const inside = relative(realRoot, realPath) || '.'
    if (
      !isDescendantOrEqual(realPath, realRoot) ||
      (inside !== '.' && !sourceRelativePath.safeParse(inside).success)
    ) {
      return OUTSIDE
    }
    const item = itemOf(await lstat(realPath))
    return item
      ? { found: { item, realPath, path: inside } }
      : { refusal: { state: 'unsupported' } }
  } catch (error) {
    return refusalOf(join(root, path), error)
  }
}

/** The bytes of a file in a workspace now. They stay here. */
export async function workspaceFileBytes(
  root: string,
  path: string,
  signal: AbortSignal
): Promise<{ bytes: Buffer } | { refusal: Refusal }> {
  if (sourcePathExclusion(path) === 'secret') {
    return { refusal: { state: 'unsupported', reason: 'secret' } }
  }
  const realRoot = await realpath(root)
  const read = await readContainedSource(realRoot, path, sourceDirectoryCheck(realRoot), signal)
  switch (read.kind) {
    case 'file':
      return { bytes: read.bytes }
    case 'absent':
      return MISSING
    case 'link':
      return OUTSIDE
    case 'oversized':
      return { refusal: { state: 'unsupported', reason: 'too_large' } }
    case 'unsupported':
      return { refusal: { state: 'unsupported' } }
    case 'changed':
    case 'unreadable':
      return OFFLINE
  }
}

/** What the lines of a file say now, as a digest. */
export async function linesAt(
  root: string,
  path: string,
  range: { start: number; end: number },
  signal: AbortSignal
): Promise<{ lines: FileReferenceInspection['lines'] | null } | { refusal: Refusal }> {
  const read = await workspaceFileBytes(root, path, signal)
  return 'refusal' in read ? read : { lines: sourceLines(read.bytes, range) }
}
