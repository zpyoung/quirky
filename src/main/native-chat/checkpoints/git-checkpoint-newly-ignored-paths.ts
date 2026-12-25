import { lstat } from 'node:fs/promises'
import path from 'node:path'
import { runCheckpointGit, type CheckpointGitTarget } from './git-checkpoint-env'
import { noLongerStaged } from './git-checkpoint-index-staleness'
import {
  resolveCheckpointCommit,
  resolveHeadCommit,
  resolveLocalGitTopLevel
} from './git-checkpoint-repo-probe'

const LIST_MAX_BUFFER = 16 * 1024 * 1024

/** Files a restore of `checkpointRef` would write that ordinary staging now skips as ignored, relative to the repository root. */
export async function listNewlyIgnoredCheckpointPaths(
  target: CheckpointGitTarget,
  checkpointRef: string
): Promise<string[]> {
  const [commitOid, head, topLevel] = await Promise.all([
    resolveCheckpointCommit(target, checkpointRef),
    resolveHeadCommit(target),
    resolveLocalGitTopLevel(target.cwd)
  ])
  if (!commitOid || !topLevel) {
    return []
  }
  // Files in HEAD are always in the capture index, ignored or not.
  const listArgs = head
    ? ['diff-tree', '-r', '-z', '--name-only', '--no-renames', '--diff-filter=A', head, commitOid]
    : ['ls-tree', '-r', '-z', '--name-only', '--full-name', commitOid]
  const listed = await runCheckpointGit(target, [...listArgs, '--', '.'], {
    maxBuffer: LIST_MAX_BUFFER
  })
  const ownedDirectories = new Map<string, boolean>()
  // Git refuses paths behind a symlink and cannot stage files that belong to a nested repository.
  const isOwnedDirectory = async (directory: string): Promise<boolean> => {
    if (directory === '.') {
      return true
    }
    const known = ownedDirectories.get(directory)
    if (known !== undefined) {
      return known
    }
    const hostPath = path.join(topLevel, directory)
    const owned =
      (await isOwnedDirectory(path.dirname(directory))) &&
      (await lstat(hostPath).then(
        (info) => info.isDirectory(),
        () => false
      )) &&
      (await lstat(path.join(hostPath, '.git')).then(
        () => false,
        () => true
      ))
    ownedDirectories.set(directory, owned)
    return owned
  }
  const present: string[] = []
  for (const entry of listed.stdout.split('\0')) {
    if (!entry || !(await isOwnedDirectory(path.dirname(entry)))) {
      continue
    }
    const info = await lstat(path.join(topLevel, entry)).catch(() => null)
    if (info?.isFile() || info?.isSymbolicLink()) {
      present.push(entry)
    }
  }
  if (present.length === 0) {
    return []
  }
  const ignored = await noLongerStaged(target, topLevel, present)
  if (!ignored) {
    throw new Error('Could not inspect ignored files before capturing the workspace.')
  }
  return [...ignored]
}
