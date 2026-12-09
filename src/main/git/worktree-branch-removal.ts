import {
  branchHasNoUnmergedChangesWithLazyTargetRefresh,
  getBranchCleanupTargetRefs,
  type GitBranchCleanupExecOptions
} from '../../shared/git-branch-cleanup'
import type { RemoveWorktreeResult } from '../../shared/worktree/create-types'
import { withLocalGitCapabilityCacheForExecution } from './git-capability-state'
import { withRepoRefMaintenancePaused } from './local-repo-ref-maintenance'
import { gitExecFileAsync } from './runner'
import { createLocalGitObjectQuarantine } from './local-git-object-quarantine'
import { isBranchReservedByWorktreeOperation } from '../../shared/git-worktree-admin'
import { parseWorktreeList } from '../../shared/git-worktree-porcelain-parser'
import { isBranchCheckedOutInWorktreeError } from '../../shared/git-branch-delete-refusal'
import { isShowRefNoMatchError } from '../../shared/git-show-ref-no-match'
import type { GitWorktreeExecOptions, RemoveWorktreeOptions } from './worktree-operation-options'
import { gitExecOptions, normalizeLocalBranchRef } from './worktree-operation-options'

export async function localBranchExists(
  repoPath: string,
  branchName: string,
  options: RemoveWorktreeOptions = {}
): Promise<boolean> {
  try {
    await gitExecFileAsync(
      ['show-ref', '--verify', '--quiet', '--', `refs/heads/${branchName}`],
      gitExecOptions(repoPath, options)
    )
    return true
  } catch (error) {
    // only show-ref exit 1 proves absence; other errors must fail removal, not skip branch cleanup
    if (!isShowRefNoMatchError(error)) {
      throw error
    }
    return false
  }
}

/**
 * Deletes the removed worktree's branch only when Git proves it adds nothing to its base, and
 * reports the outcome. Unproven branches are preserved: a delete must never discard commits.
 */
export async function deleteBranchAfterWorktreeRemoval(
  repoPath: string,
  branchName: string,
  branchHead: string,
  options: RemoveWorktreeOptions
): Promise<RemoveWorktreeResult> {
  if (options.forceBranchDelete === true) {
    // force delete is reserved for failed-creation rollback
    try {
      const outcome = await forceDeleteBranchViaGit(repoPath, branchName, options)
      return outcome === 'checked-out'
        ? { branchDeleted: false, branchDeleteOutcome: 'checked-out' }
        : { branchDeleted: true, branchDeleteOutcome: 'deleted' }
    } catch (error) {
      if (!(await localBranchExists(repoPath, branchName, options).catch(() => true))) {
        return { branchDeleted: false, branchDeleteOutcome: 'not-found' }
      }
      const preservedHead =
        (await readLiveLocalBranchHead(repoPath, branchName, options)) ?? branchHead
      console.warn(
        `[git] Preserved local branch "${branchName}" after removing worktree (force delete failed)`,
        error
      )
      return preservedBranchResult(branchName, preservedHead)
    }
  }

  const runGit = (args: string[], cwd: string) =>
    gitExecFileAsync(args, gitExecOptions(cwd, options))
  try {
    // read the live tip before proving the merge so compare-and-delete rejects concurrent commits
    const liveHead = await readLiveLocalBranchHead(repoPath, branchName, options)
    if (!liveHead) {
      if (!(await localBranchExists(repoPath, branchName, options).catch(() => true))) {
        return { branchDeleted: false, branchDeleteOutcome: 'not-found' }
      }
      throw new Error(`Could not resolve local branch "${branchName}".`)
    }
    if (await localBranchHasNoUnmergedChanges(repoPath, branchName, liveHead, options)) {
      // checks the branch is free itself, so a checked-out branch is reported by its refusal
      await forceDeleteLocalBranch(repoPath, branchName, liveHead, runGit, options)
      return { branchDeleted: true, branchDeleteOutcome: 'deleted' }
    }
    const preservedHead =
      (await readLiveLocalBranchHead(repoPath, branchName, options)) ?? liveHead ?? branchHead
    console.warn(
      `[git] Preserved local branch "${branchName}" after removing worktree (not fully merged)`
    )
    return preservedBranchResult(branchName, preservedHead)
  } catch (error) {
    if (isBranchCheckedOutInWorktreeError(error) || error instanceof BranchCheckedOutError) {
      return { branchDeleted: false, branchDeleteOutcome: 'checked-out' }
    }
    const preservedHead =
      (await readLiveLocalBranchHead(repoPath, branchName, options)) ?? branchHead
    console.warn(
      `[git] Preserved local branch "${branchName}" after removing worktree (not fully merged)`,
      error
    )
    return preservedBranchResult(branchName, preservedHead)
  }
}

class BranchCheckedOutError extends Error {
  constructor(branchName: string) {
    super(`Local branch "${branchName}" is checked out in another worktree.`)
    this.name = 'BranchCheckedOutError'
  }
}

function preservedBranchResult(branchName: string, head: string | undefined): RemoveWorktreeResult {
  return {
    branchDeleted: false,
    branchDeleteOutcome: 'preserved',
    preservedBranch: { branchName, ...(head ? { head } : {}) }
  }
}

async function readLiveLocalBranchHead(
  repoPath: string,
  branchName: string,
  options: GitWorktreeExecOptions = {}
): Promise<string | undefined> {
  try {
    // refs/heads/ keeps a branch name from reading as a flag
    const { stdout } = await gitExecFileAsync(
      ['rev-parse', '--verify', '--quiet', `refs/heads/${branchName}^{commit}`],
      gitExecOptions(repoPath, options)
    )
    const head = stdout.trim()
    return head.length > 0 ? head : undefined
  } catch {
    return undefined
  }
}

async function forceDeleteBranchViaGit(
  repoPath: string,
  branchName: string,
  options: GitWorktreeExecOptions = {}
): Promise<'deleted' | 'checked-out'> {
  try {
    await gitExecFileAsync(['branch', '-D', '--', branchName], gitExecOptions(repoPath, options))
    return 'deleted'
  } catch (error) {
    if (isBranchCheckedOutInWorktreeError(error)) {
      return 'checked-out'
    }
    throw error
  }
}

/** Git's proof that a local branch adds no changes to its base, squash and rebase merges included. */
async function localBranchHasNoUnmergedChanges(
  repoPath: string,
  branchName: string,
  branchOid: string,
  options: GitWorktreeExecOptions
): Promise<boolean> {
  const quarantine = createLocalGitObjectQuarantine(repoPath, options)
  const runGit = (args: string[], execOptions?: GitBranchCleanupExecOptions) => {
    const run = (env?: NodeJS.ProcessEnv) =>
      gitExecFileAsync(args, {
        ...gitExecOptions(repoPath, options),
        ...(execOptions?.stdin !== undefined ? { stdin: execOptions.stdin } : {}),
        ...(env ? { env } : {})
      })
    return execOptions?.discardWrittenObjects ? quarantine.run(run) : run(undefined)
  }
  const targetRefs = await getBranchCleanupTargetRefs(runGit, branchName)
  return withLocalGitCapabilityCacheForExecution(
    { cwd: repoPath, wslDistro: options.wslDistro, signal: options.signal },
    (capabilities) =>
      branchHasNoUnmergedChangesWithLazyTargetRefresh(
        runGit,
        branchName,
        targetRefs,
        capabilities,
        branchOid
      )
  )
}

export async function forceDeleteLocalBranch(
  repoPath: string,
  branchName: string,
  expectedHead: string,
  runGit: (args: string[], cwd: string) => Promise<{ stdout: string; stderr: string }> = (
    args,
    cwd
  ) => gitExecFileAsync(args, gitExecOptions(cwd, options)),
  options: GitWorktreeExecOptions = {}
): Promise<void> {
  if (!branchName || branchName.includes('\0')) {
    throw new Error('Invalid branch name')
  }
  if (!expectedHead) {
    throw new Error(
      `Cannot force-delete local branch "${branchName}" without the commit Git preserved.`
    )
  }
  if (await isLocalBranchCheckedOut(repoPath, branchName, runGit, options)) {
    throw new BranchCheckedOutError(branchName)
  }
  // Why: stale toast actions must not delete a branch that moved; `update-ref -d` deletes only if the ref still == expectedHead.
  try {
    // `update-ref -d` needs the packed-refs lock a running idle pack holds while
    // it rewrites; waits it out rather than cancelling the pack.
    await withRepoRefMaintenancePaused('branch-delete', () =>
      runGit(['update-ref', '--no-deref', '-d', `refs/heads/${branchName}`, expectedHead], repoPath)
    )
  } catch {
    throw new Error(
      `Local branch "${branchName}" changed after the workspace was deleted. Review it before deleting it.`
    )
  }
  try {
    if (await isLocalBranchCheckedOut(repoPath, branchName, runGit, options)) {
      throw new BranchCheckedOutError(branchName)
    }
  } catch (error) {
    try {
      const args = ['update-ref', '--no-deref', `refs/heads/${branchName}`, expectedHead, '']
      await (options.signal
        ? gitExecFileAsync(args, gitExecOptions(repoPath, { wslDistro: options.wslDistro }))
        : runGit(args, repoPath))
    } catch (restoreError) {
      console.warn(
        `[git] Failed to restore local branch "${branchName}" after concurrent checkout`,
        restoreError
      )
    }
    throw error
  }
  try {
    await runGit(['config', '--remove-section', `branch.${branchName}`], repoPath)
  } catch {
    // Best-effort parity with `git branch -D`; stale config is harmless.
  }
}

async function isLocalBranchCheckedOut(
  repoPath: string,
  branchName: string,
  runGit: (args: string[], cwd: string) => Promise<{ stdout: string; stderr: string }>,
  options: GitWorktreeExecOptions
): Promise<boolean> {
  const { stdout } = await runGit(['worktree', 'list', '--porcelain'], repoPath)
  const worktrees = parseWorktreeList(stdout)
  return (
    worktrees.some((worktree) => normalizeLocalBranchRef(worktree.branch) === branchName) ||
    isBranchReservedByWorktreeOperation(repoPath, branchName, worktrees, options)
  )
}
