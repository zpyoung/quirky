// The exact contents a check runs against: a Git tree where there is one, and a digest over paths
// and contents in a plain folder. Never throws; what can't be read is unavailable, not assumed.

import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, readdir, readlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { CheckInput } from '../../../packages/plugin-sdk/check-results'
import { listTreeChanges, snapshotWorkspaceTree } from '../../git/turn-tree-snapshot'
import { gitExecFileAsync } from '../../git/runner'
import type { ChangedPath } from './check-plan'

const MAX_FOLDER_FILES = 5_000
const MAX_FOLDER_BYTES = 128 * 1024 * 1024
/** Installed packages, and what Git and Quirky keep for themselves, such as a loop's notes. */
const UNREAD_FOLDERS = new Set(['.git', '.quirky', 'node_modules'])

/** A folder's files by path, each with a digest of its contents. */
type FolderFiles = Record<string, string>
export type WorkspaceCheckInput = { input: CheckInput; folder?: FolderFiles }

const unavailable = (reason: string): WorkspaceCheckInput => ({
  input: { kind: 'unavailable', reason }
})

/** Another request may have changed the files before this one's could be read. */
export const FILES_MOVED_ON = 'files_moved_on'
export const MOVED_ON: CheckInput = { kind: 'unavailable', reason: FILES_MOVED_ON }

class FolderTooLarge extends Error {}

async function fileDigest(path: string, spend: (bytes: number) => void): Promise<string> {
  const digest = createHash('sha256')
  // O_NONBLOCK keeps a file swapped for a pipe from hanging the read.
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  for await (const chunk of handle.createReadStream()) {
    spend(chunk.length)
    digest.update(chunk)
  }
  return digest.digest('hex')
}

async function readFolder(directory: string): Promise<FolderFiles> {
  const files: FolderFiles = {}
  let count = 0
  let bytes = 0
  const spend = (size: number): void => {
    bytes += size
    if (bytes > MAX_FOLDER_BYTES) {
      throw new FolderTooLarge()
    }
  }
  const visit = async (folder: string): Promise<void> => {
    const entries = await readdir(join(directory, folder), { withFileTypes: true })
    for (const entry of entries) {
      const path = folder === '' ? entry.name : `${folder}/${entry.name}`
      if (entry.isDirectory()) {
        if (!UNREAD_FOLDERS.has(entry.name)) {
          await visit(path)
        }
        continue
      }
      count += 1
      if (count > MAX_FOLDER_FILES) {
        throw new FolderTooLarge()
      }
      const file = join(directory, path)
      if (entry.isSymbolicLink()) {
        // A link is its target text; following it could read outside the workspace.
        files[path] = `link:${createHash('sha256')
          .update(await readlink(file))
          .digest('hex')}`
      } else if (entry.isFile()) {
        const { mode } = await lstat(file)
        files[path] =
          `${(mode & 0o111) === 0 ? 'file' : 'program'}:${await fileDigest(file, spend)}`
      } else {
        files[path] = 'special'
      }
    }
  }
  await visit('')
  return files
}

export function folderManifest(files: FolderFiles): string {
  const digest = createHash('sha256')
  for (const path of Object.keys(files).sort()) {
    digest.update(`${path}\0${files[path]}\0`)
  }
  return digest.digest('hex')
}

export async function readWorkspaceCheckInput(directory: string): Promise<WorkspaceCheckInput> {
  const snapshot = await snapshotWorkspaceTree(directory, { subfolder: true, seedIndex: true })
  if ('tree' in snapshot) {
    return {
      input: { kind: 'git-worktree', base: null, head: snapshot.tree, changes: 'clean' }
    }
  }
  if ('failed' in snapshot) {
    return unavailable('snapshot_failed')
  }
  try {
    const folder = await readFolder(directory)
    return { input: { kind: 'folder-manifest', manifest: folderManifest(folder) }, folder }
  } catch (error) {
    return unavailable(error instanceof FolderTooLarge ? 'folder_too_large' : 'folder_unreadable')
  }
}

/** What differs between two readings of a workspace; null when that can't be told. */
export async function changedSince(
  directory: string,
  before: WorkspaceCheckInput,
  after: WorkspaceCheckInput
): Promise<ChangedPath[] | null> {
  if (before.input.kind === 'git-worktree' && after.input.kind === 'git-worktree') {
    if (before.input.head === after.input.head) {
      return []
    }
    try {
      const files = await listTreeChanges(directory, before.input.head, after.input.head)
      return files.flatMap(({ path, oldPath, status }) => [
        { path, deleted: status === 'deleted' },
        ...(oldPath === undefined ? [] : [{ path: oldPath, deleted: true }])
      ])
    } catch {
      return null
    }
  }
  if (before.folder && after.folder) {
    const [was, is] = [before.folder, after.folder]
    return [...new Set([...Object.keys(was), ...Object.keys(is)])]
      .filter((path) => was[path] !== is[path])
      .map((path) => ({ path, deleted: !Object.hasOwn(is, path) }))
  }
  return null
}

/** The commit the workspace is on; null for a folder without one. */
export function workspaceCommit(directory: string): Promise<string | null> {
  return gitExecFileAsync(['rev-parse', '--verify', 'HEAD'], { cwd: directory })
    .then(({ stdout }) => stdout.trim())
    .catch(() => null)
}

/** The input a CI run of `head` covered; null when this repository doesn't have that commit. */
export async function commitCheckInput(
  directory: string,
  head: string
): Promise<CheckInput | null> {
  try {
    const { stdout } = await gitExecFileAsync(['rev-parse', '--verify', `${head}^{tree}`], {
      cwd: directory
    })
    const tree = stdout.trim()
    return /^[0-9a-f]{40,64}$/.test(tree)
      ? { kind: 'git-worktree', base: null, head: tree, changes: 'clean' }
      : null
  } catch {
    return null
  }
}
