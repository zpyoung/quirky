import { existsSync, rmSync } from 'node:fs'
import { gitExecFileAsync } from '../git/command-runner/git-exec-file'

async function git(cwd: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
  const { stdout } = await gitExecFileAsync(args, env ? { cwd, env } : { cwd })
  return stdout
}

function splitNul(output: string): string[] {
  return output.split('\0').filter((entry) => entry.length > 0)
}

function sortedUnique(paths: string[]): string[] {
  return [...new Set(paths)].sort()
}

/** `rev-parse --verify --quiet` exits 1 for a missing ref; any other failure is a real error. */
async function refExists(cwd: string, ref: string): Promise<boolean> {
  try {
    await git(cwd, ['rev-parse', '--verify', '--quiet', ref])
    return true
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 1) {
      return false
    }
    throw error
  }
}

export async function addTaskWorktree(
  repoPath: string,
  worktreePath: string,
  branch: string,
  base: string
): Promise<void> {
  await git(repoPath, ['worktree', 'add', '-b', branch, worktreePath, base])
}

/**
 * Every path the worker touched relative to `base`: tracked edits and deletions plus untracked
 * files. A rename reports both the old and the new path so scope audits see each side.
 */
export async function changedPaths(worktreePath: string, base: string): Promise<string[]> {
  const [tracked, untracked] = await Promise.all([
    git(worktreePath, ['diff', '--name-only', '-z', '--no-renames', base]),
    git(worktreePath, ['ls-files', '--others', '--exclude-standard', '-z'])
  ])
  return sortedUnique([...splitNul(tracked), ...splitNul(untracked)])
}

/**
 * Hash of the exact tree a commit of the worktree's current contents would hold. Runs against a
 * scratch index so the worktree's own index is never touched.
 */
export async function auditedTreeHash(
  worktreePath: string,
  scratchIndexPath: string
): Promise<string> {
  rmSync(scratchIndexPath, { force: true })
  const env = { ...process.env, GIT_INDEX_FILE: scratchIndexPath }
  await git(worktreePath, ['read-tree', 'HEAD'], env)
  await git(worktreePath, ['add', '-A'], env)
  return (await git(worktreePath, ['write-tree'], env)).trim()
}

/**
 * Commits the worktree and verifies the resulting tree is the one that was audited. A mismatch
 * means the worktree changed after the audit; the caller must discard the commit's branch.
 */
export async function commitAudited(
  worktreePath: string,
  message: string,
  expectedTree: string
): Promise<{ commit: string } | { error: 'tree-mismatch' | 'dirty-after-commit' }> {
  await git(worktreePath, ['add', '-A'])
  await git(worktreePath, ['commit', '--no-verify', '-m', message])
  const tree = (await git(worktreePath, ['rev-parse', 'HEAD^{tree}'])).trim()
  if (tree !== expectedTree) {
    return { error: 'tree-mismatch' }
  }
  if ((await git(worktreePath, ['status', '--porcelain'])).trim().length > 0) {
    return { error: 'dirty-after-commit' }
  }
  return { commit: await headOf(worktreePath) }
}

export async function isClean(repoPath: string): Promise<boolean> {
  return (await git(repoPath, ['status', '--porcelain'])).trim().length === 0
}

export async function headOf(repoPath: string): Promise<string> {
  return (await git(repoPath, ['rev-parse', 'HEAD'])).trim()
}

/**
 * Merges `branch` with a merge commit. Any failed merge is aborted so the tree is left as it was.
 * Only unmerged paths count as a conflict; other failures (for example a commit that cannot be
 * signed) are rethrown.
 */
export async function mergeNoFf(
  repoPath: string,
  branch: string
): Promise<{ mergeCommit: string } | { error: 'conflict' }> {
  try {
    await git(repoPath, ['merge', '--no-ff', '--no-edit', '--no-verify', branch])
  } catch (error) {
    if (await refExists(repoPath, 'MERGE_HEAD')) {
      // a merge can also stop after a clean merge when only creating its commit fails
      const unmerged = splitNul(
        await git(repoPath, ['diff', '--name-only', '-z', '--diff-filter=U'])
      )
      await git(repoPath, ['merge', '--abort'])
      if (unmerged.length > 0) {
        return { error: 'conflict' }
      }
    }
    throw error
  }
  return { mergeCommit: await headOf(repoPath) }
}

export async function changedBetween(
  repoPath: string,
  from: string,
  to: string,
  paths: string[]
): Promise<string[]> {
  if (paths.length === 0) {
    return []
  }
  const output = await git(repoPath, ['diff', '--name-only', '-z', from, to, '--', ...paths])
  return sortedUnique(splitNul(output))
}

/**
 * Removes the task worktree and, when given, its branch. Safe to call again after a partial or
 * completed removal.
 */
export async function removeTaskWorktree(
  repoPath: string,
  worktreePath: string,
  branch: string | null
): Promise<void> {
  try {
    await git(repoPath, ['worktree', 'remove', '--force', worktreePath])
  } catch (error) {
    if (existsSync(worktreePath)) {
      throw error
    }
    await git(repoPath, ['worktree', 'prune'])
  }
  if (branch !== null && (await refExists(repoPath, `refs/heads/${branch}`))) {
    await git(repoPath, ['branch', '-D', branch])
  }
}

export async function pushBranch(repoPath: string, remote: string, branch: string): Promise<void> {
  await git(repoPath, ['push', remote, branch])
}
