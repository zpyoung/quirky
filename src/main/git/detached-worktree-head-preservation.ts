import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { sanitizeBranchSlug } from '../../shared/branch-name-from-work'
import { getRuntimePathBasename } from '../../shared/cross-platform-path'
import type { RemoveWorktreeResult } from '../../shared/worktree/create-types'
import { CHECKPOINT_REFS_PREFIX } from '../native-chat/checkpoints/git-checkpoint-env'
import { resolveUniqueBranchName } from './branch-rename'
import { gitExecFileAsync } from './runner'
import { resolveGitDir } from './source-control/resolve-git-dir'
import { type RemoveWorktreeOptions, gitExecOptions } from './worktree-operation-options'

/** A branch paused mid-rebase lists as detached, but the branch still holds its commits. */
async function isRebasingABranch(
  worktreePath: string,
  options: RemoveWorktreeOptions
): Promise<boolean> {
  const gitDir = await resolveGitDir(worktreePath, options)
  for (const dir of ['rebase-merge', 'rebase-apply']) {
    try {
      const ref = (await readFile(join(gitDir, dir, 'head-name'), 'utf8')).trim()
      return ref.startsWith('refs/heads/')
    } catch {
      // only one backend's directory exists
    }
  }
  return false
}

/** Re-read inside the delete slot: teardown after the caller's listing can still commit on the detached HEAD. */
export async function readDetachedHeadBeforeRemoval(
  worktreePath: string,
  listedHead: string,
  options: RemoveWorktreeOptions
): Promise<string> {
  if (!listedHead) {
    return ''
  }
  if (await isRebasingABranch(worktreePath, options).catch(() => false)) {
    return ''
  }
  try {
    // an empty prefix proves Git did not discover a parent repository
    const [prefix, head] = (
      await gitExecFileAsync(
        ['rev-parse', '--show-prefix', 'HEAD'],
        gitExecOptions(worktreePath, options)
      )
    ).stdout.split(/\r?\n/)
    return prefix === '' && head ? head : listedHead
  } catch {
    return listedHead
  }
}

/** A detached checkout has no branch to keep, so park commits no ref holds on a new one. Run after removal so the checkout's own HEAD no longer counts. */
export async function preserveDetachedHeadAfterWorktreeRemoval(
  repoPath: string,
  worktreePath: string,
  head: string,
  options: RemoveWorktreeOptions
): Promise<RemoveWorktreeResult> {
  const execOptions = gitExecOptions(repoPath, options)
  if (await isHeadHeldByDurableRef(head, execOptions)) {
    return { branchDeleted: false, branchDeleteOutcome: 'detached' }
  }
  const folder = sanitizeBranchSlug(getRuntimePathBasename(worktreePath)).slice(0, 40)
  const baseName = `detached-${folder.replace(/-+$/, '') || 'workspace'}-${head.slice(0, 7)}`
  const branchName = await resolveUniqueBranchName(
    (args) => gitExecFileAsync(args, execOptions),
    baseName,
    (leaf) => leaf,
    ''
  )
  if (!branchName) {
    return unsavedDetachedHeadResult(head, `no free branch name starting with "${baseName}"`)
  }
  try {
    // the empty old value makes Git refuse to move a branch created since the name was picked
    await gitExecFileAsync(['update-ref', `refs/heads/${branchName}`, head, ''], execOptions)
  } catch (error) {
    return unsavedDetachedHeadResult(head, error)
  }
  console.warn(`[git] Preserved detached HEAD ${head} of a removed worktree on "${branchName}"`)
  return {
    branchDeleted: false,
    branchDeleteOutcome: 'detached',
    preservedBranch: { branchName, head, reason: 'detached-commits' }
  }
}

// the checkout is already gone, so report the recovery instead of failing the delete
function unsavedDetachedHeadResult(head: string, reason: unknown): RemoveWorktreeResult {
  console.warn(`[git] Failed to preserve detached HEAD ${head} of a removed worktree`, reason)
  return {
    branchDeleted: false,
    branchDeleteOutcome: 'detached',
    warning: `The workspace was deleted, but Quirky couldn't keep its commits on a branch. Recover them with: git branch <name> ${head}`,
    unsavedDetachedHead: head
  }
}

async function isHeadHeldByDurableRef(
  head: string,
  execOptions: ReturnType<typeof gitExecOptions>
): Promise<boolean> {
  try {
    // cheap check first: a walk over every ref costs seconds in repos with ~100k refs
    const beyondDefault = await gitExecFileAsync(
      [
        'rev-list',
        '--ignore-missing',
        '--max-count=1',
        head,
        '--not',
        'refs/remotes/origin/HEAD',
        'HEAD'
      ],
      execOptions
    )
    if (!beyondDefault.stdout.trim()) {
      return true
    }
    // checkpoint commits are children of HEAD and their refs are swept with the deleted workspace's chats
    const { stdout } = await gitExecFileAsync(
      [
        'rev-list',
        '--max-count=1',
        head,
        '--not',
        `--exclude=${CHECKPOINT_REFS_PREFIX}/*`,
        '--all'
      ],
      execOptions
    )
    return !stdout.trim()
  } catch (error) {
    // one broken ref fails the walk; an extra branch beats losing the commits
    console.warn(`[git] Could not check whether a ref holds detached HEAD ${head}`, error)
    return false
  }
}
