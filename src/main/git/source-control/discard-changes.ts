import * as path from 'node:path'
import {
  removeSafeUntrackedDiscardTarget,
  removeSafeUntrackedDiscardTargets
} from '../../../shared/git-discard-path-safety'
import { partitionTrackedPathSpecs } from '../../../shared/git-tracked-pathspecs'
import type { GitRuntimeOptions } from '../git-runtime-options'
import { gitOptionsForWorktree } from '../git-runtime-options'
import { gitExecFileAsync } from '../runner'
import { invalidateGitReadCaches } from './git-read-cache-invalidation'
import { bulkPathspecCommands, literalPathspec } from './git-pathspec'
import { encodeGitPathspecs } from '../../../shared/git-pathspec-stdin'
import {
  listIntentToAddPaths,
  listTrackedIndexEntries,
  removeIntentToAddEntries
} from './intent-to-add-discard'

/**
 * Discard working tree changes for a file.
 */
export async function discardChanges(
  worktreePath: string,
  filePath: string,
  options: GitRuntimeOptions = {}
): Promise<void> {
  invalidateGitReadCaches()
  const resolvedWorktree = path.resolve(worktreePath)
  const resolvedTarget = path.resolve(worktreePath, filePath)
  try {
    if (!isWithinWorktree(path, resolvedWorktree, resolvedTarget)) {
      throw new Error(`Path "${filePath}" resolves outside the worktree`)
    }

    const trackedEntries = await listTrackedIndexEntries(worktreePath, [filePath], options)
    const tracked = trackedEntries.paths.length > 0
    const emptyIndexEntry = trackedEntries.emptyBlobModes.has(filePath)
    const intentToAdd =
      emptyIndexEntry && (await listIntentToAddPaths(worktreePath, [filePath], options)).size > 0

    if (tracked && !intentToAdd) {
      await gitExecFileAsync(['restore', '--worktree', '--', literalPathspec(filePath)], {
        ...gitOptionsForWorktree(worktreePath, options)
      })
      return
    }

    await removeSafeUntrackedDiscardTarget(worktreePath, filePath, async (targetPath) => {
      if (intentToAdd) {
        const removedPaths = await removeIntentToAddEntries(
          worktreePath,
          [targetPath],
          trackedEntries.emptyBlobModes,
          options
        )
        if (removedPaths.length === 0) {
          return
        }
      }
      await cleanUntrackedPaths(worktreePath, [targetPath], '-ffdx', options)
    })
  } finally {
    invalidateGitReadCaches()
  }
}

async function cleanUntrackedPaths(
  worktreePath: string,
  filePaths: readonly string[],
  cleanFlags: '-fdx' | '-ffdx',
  options: GitRuntimeOptions = {}
): Promise<void> {
  // Why: Git pathspec cleanup avoids raw recursive deletion through symlinked parents.
  // A pathspec-free `clean` would sweep the whole worktree; the chunker emits no empty chunk.
  const commands = bulkPathspecCommands(['clean', cleanFlags, '--'], filePaths)
  for (const args of commands) {
    await gitExecFileAsync(args, { ...gitOptionsForWorktree(worktreePath, options) })
  }
}

/**
 * Discard working tree changes for many paths in a small number of subprocesses.
 */
export async function bulkDiscardChanges(
  worktreePath: string,
  filePaths: string[],
  options: GitRuntimeOptions = {}
): Promise<void> {
  invalidateGitReadCaches()
  if (filePaths.length === 0) {
    return
  }

  try {
    const resolvedWorktree = path.resolve(worktreePath)
    for (const filePath of filePaths) {
      const resolvedTarget = path.resolve(worktreePath, filePath)
      if (!isWithinWorktree(path, resolvedWorktree, resolvedTarget)) {
        throw new Error(`Path "${filePath}" resolves outside the worktree`)
      }
    }

    const trackedEntries = await listTrackedIndexEntries(worktreePath, filePaths, options)
    const { trackedPaths, untrackedPaths } = partitionTrackedPathSpecs(
      filePaths,
      trackedEntries.paths
    )
    const intentToAddCandidates = trackedPaths.filter((filePath) =>
      trackedEntries.emptyBlobModes.has(filePath)
    )
    const intentToAddPaths =
      intentToAddCandidates.length > 0
        ? await listIntentToAddPaths(worktreePath, intentToAddCandidates, options)
        : new Set<string>()
    const restorePaths = trackedPaths.filter((filePath) => !intentToAddPaths.has(filePath))
    const intentToAddList = [...intentToAddPaths]
    await removeSafeUntrackedDiscardTargets(
      worktreePath,
      [...untrackedPaths, ...intentToAddList],
      async () => {
        const removedIntentToAddPaths =
          intentToAddList.length > 0
            ? await removeIntentToAddEntries(
                worktreePath,
                intentToAddList,
                trackedEntries.emptyBlobModes,
                options
              )
            : []
        const pathsToClean = [...untrackedPaths, ...removedIntentToAddPaths]
        if (pathsToClean.length > 0) {
          // Why: a single -f makes git skip nested repos and worktrees, which only a single-path discard may delete.
          await cleanUntrackedPaths(worktreePath, pathsToClean, '-fdx', options)
        }
      },
      async () => {
        if (restorePaths.length === 0) {
          return
        }
        await gitExecFileAsync(
          ['restore', '--worktree', '--pathspec-from-file=-', '--pathspec-file-nul'],
          {
            ...gitOptionsForWorktree(worktreePath, options),
            stdin: encodeGitPathspecs(restorePaths.map((filePath) => literalPathspec(filePath)))
          }
        )
      }
    )
  } finally {
    invalidateGitReadCaches()
  }
}

export function isWithinWorktree(
  pathApi: Pick<typeof path, 'isAbsolute' | 'relative' | 'sep'>,
  resolvedWorktree: string,
  resolvedTarget: string
): boolean {
  const relativeTarget = pathApi.relative(resolvedWorktree, resolvedTarget)
  return !(
    relativeTarget === '' ||
    relativeTarget === '..' ||
    relativeTarget.startsWith(`..${pathApi.sep}`) ||
    pathApi.isAbsolute(relativeTarget)
  )
}
