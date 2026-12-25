import { lstat } from 'node:fs/promises'
import path from 'node:path'
import { listCleanDryRunCandidates } from './git-checkpoint-clean-discovery'
import { runCheckpointGit, type CheckpointGitTarget } from './git-checkpoint-env'
import { listPathsInsideNestedRepos } from './git-checkpoint-index-staleness'
import { chunkPathspecs } from './git-checkpoint-lfs-filters'

const LIST_MAX_BUFFER = 16 * 1024 * 1024

export class UndoSnapshotIncompleteError extends Error {
  constructor(relPath: string) {
    super(
      `Cannot restore checkpoint: "${relPath}" is now inside a nested Git repository, so the undo snapshot does not hold it.`
    )
    this.name = 'UndoSnapshotIncompleteError'
  }
}

/** Refuse before mutation if the restore would replace or remove files that `undoRef` lacks because their folder became a Git repository. */
export async function assertUndoCoversNestedRepoPaths(input: {
  target: CheckpointGitTarget
  topLevel: string
  cwdPrefix: string
  undoRef: string
  restorePaths: readonly string[]
  scratchEnv: NodeJS.ProcessEnv
}): Promise<void> {
  const { target, topLevel } = input
  // The checkpoint index lists files in the folder, so `git clean` enters it despite its `.git`.
  const cleanPaths = (await listCleanDryRunCandidates(target, input.scratchEnv)).map(
    (entry) => `${input.cwdPrefix}${entry.replace(/\/+$/, '')}`
  )
  const nested = await listPathsInsideNestedRepos(target, topLevel, [
    ...input.restorePaths,
    ...cleanPaths
  ])
  const present: string[] = []
  for (const relPath of nested) {
    const exists = await lstat(path.join(topLevel, relPath)).then(
      () => true,
      () => false
    )
    if (exists) {
      present.push(relPath)
    }
  }
  const covered = new Set<string>()
  for (const pathspecs of chunkPathspecs(present.map((entry) => `:(top,literal)${entry}`))) {
    const listed = await runCheckpointGit(
      { ...target, cwd: topLevel },
      ['ls-tree', '-z', '--name-only', input.undoRef, '--', ...pathspecs],
      { allowNonZeroExit: true, maxBuffer: LIST_MAX_BUFFER }
    )
    for (const entry of listed.stdout.split('\0')) {
      covered.add(entry)
    }
  }
  const uncovered = present.find((entry) => !covered.has(entry))
  if (uncovered !== undefined) {
    throw new UndoSnapshotIncompleteError(uncovered)
  }
}
