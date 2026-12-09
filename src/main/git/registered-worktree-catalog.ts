import { realpath } from 'node:fs/promises'
import { dirname, sep } from 'node:path'
import { throwIfSignalAborted, waitForPromiseWithSignal } from '../../shared/abort-signal-reason'
import type { GitWorktreeInfo } from '../../shared/worktree/types'
import { WorktreeCatalogUnavailableError } from '../../shared/worktree/worktree-catalog-availability'
import {
  areWorktreePathsEqual,
  canonicalWorktreePath,
  resolveRevParsePath
} from './worktree-path-comparison'
import { gitExecOptions, type GitWorktreeExecOptions } from './worktree-operation-options'
import { gitExecFileAsync } from './runner'

function isDescendant(child: string, parent: string): boolean {
  const root = canonicalWorktreePath(parent)
  const prefix = root.endsWith(sep) ? root : root + sep
  const path = canonicalWorktreePath(child)
  return path.length > prefix.length && path.startsWith(prefix)
}

function provesRoot(row: GitWorktreeInfo, root: string): boolean {
  return (
    !row.prunable &&
    (areWorktreePathsEqual(row.path, root) ||
      (row.isBare
        ? areWorktreePathsEqual(dirname(row.path), dirname(root))
        : !row.locked && isDescendant(row.path, root)))
  )
}

export async function assertRegisteredWorktreeCatalogRoot(
  root: string,
  rows: GitWorktreeInfo[],
  options: GitWorktreeExecOptions
): Promise<void> {
  if (rows.some((row) => provesRoot(row, root))) {
    return
  }
  const canonical = await waitForPromiseWithSignal(
    realpath(root).catch(() => null),
    options.signal
  )
  if (canonical && rows.some((row) => provesRoot(row, canonical))) {
    return
  }
  const bare = rows.find((row) => row.isBare && !row.prunable)
  if (canonical && bare && !rows.some((row) => row.prunable)) {
    try {
      // This reads only the registered folder's .git entry, not an ancestor's.
      const { stdout } = await gitExecFileAsync(
        ['rev-parse', '--resolve-git-dir', '.git'],
        gitExecOptions(root, options)
      )
      const target = resolveRevParsePath(root, stdout.replace(/\r?\n$/, ''))
      if (
        areWorktreePathsEqual(target, bare.path) ||
        areWorktreePathsEqual(
          ...(await waitForPromiseWithSignal(
            Promise.all([realpath(target), realpath(bare.path)]),
            options.signal
          ))
        )
      ) {
        return
      }
    } catch {
      throwIfSignalAborted(options.signal)
    }
  }
  throw new WorktreeCatalogUnavailableError(
    `Could not verify the Git worktree catalog for ${root}.`
  )
}
