import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { GitGraphCommitAction, GitScmHead } from '../../shared/git-graph-types'
import { runWithGitOperationLock } from '../../shared/git-operation-lock'
import { gitOptionsForWorktree, type GitRuntimeOptions } from './git-runtime-options'
import { gitExecFileAsync, gitOptionalLocksDisabledEnv, gitStreamStdout } from './runner'
import { resolveGitDir } from './source-control/resolve-git-dir'
import { runWithGitReadCacheInvalidation } from './source-control/git-read-cache-invalidation'
import { readGitScmHead } from './git-scm-head'

const pausedMarkers = [
  'rebase-merge',
  'rebase-apply',
  'MERGE_HEAD',
  'CHERRY_PICK_HEAD',
  'REVERT_HEAD',
  'sequencer',
  'BISECT_START'
]

async function markerExists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return false
    }
    throw error
  }
}

type GitCheckoutOptions = GitRuntimeOptions & { assertCheckoutIdle?: () => Promise<void> }

async function withCheckoutMutation(
  cwd: string,
  options: GitCheckoutOptions,
  requireCleanTree: boolean,
  expectedHead: GitScmHead | undefined,
  run: (head: GitScmHead) => Promise<void>
): Promise<void> {
  const execution = gitOptionsForWorktree(cwd, { ...options, admissionTier: 'interactive' })
  const gitDir = await resolveGitDir(cwd, options)
  await runWithGitOperationLock(gitDir, options.signal, async () => {
    const paused = await Promise.all(
      pausedMarkers.map((marker) => markerExists(join(gitDir, marker)))
    )
    if (paused.includes(true)) {
      throw new Error(
        'Finish or abort the Git operation in progress before changing this checkout.'
      )
    }
    if (requireCleanTree) {
      const { stoppedEarly: dirty } = await gitStreamStdout(
        ['status', '--porcelain=v1', '-z', '--untracked-files=normal', '--ignore-submodules=none'],
        { ...execution, env: gitOptionalLocksDisabledEnv(), onStdout: (chunk) => chunk.length > 0 }
      )
      if (dirty) {
        throw new Error(
          'Commit, stash, or discard uncommitted changes before changing this checkout.'
        )
      }
    }
    const head = await readGitScmHead(cwd, { ...options, admissionTier: 'interactive' })
    if (expectedHead && (expectedHead.ref !== head.ref || expectedHead.oid !== head.oid)) {
      throw new Error('HEAD changed. Refresh Source Control before trying again.')
    }
    await options.assertCheckoutIdle?.()
    await runWithGitReadCacheInvalidation(() => run(head))
  })
}

async function requireReachableDetachedHead(
  cwd: string,
  options: GitRuntimeOptions
): Promise<void> {
  const { stdout: anchors } = await gitExecFileAsync(
    [
      'for-each-ref',
      '--contains=HEAD',
      '--count=1',
      '--format=%(refname)',
      'refs/heads',
      'refs/remotes',
      'refs/tags'
    ],
    gitOptionsForWorktree(cwd, options)
  )
  if (!anchors.trim()) {
    throw new Error('Create a branch to keep the commits on this detached HEAD before leaving it.')
  }
}

export async function switchGitScmBranch(
  cwd: string,
  branch: string,
  mode: 'local' | 'remote' | 'create',
  options: GitCheckoutOptions = {},
  expectedHead?: GitScmHead,
  requireCleanForCreate = false
): Promise<void> {
  if (!branch || branch.startsWith('-') || branch === 'HEAD') {
    throw new Error('Enter a valid branch name.')
  }
  const exec = gitOptionsForWorktree(cwd, { ...options, admissionTier: 'interactive' })
  const ref = `${mode === 'remote' ? 'refs/remotes' : 'refs/heads'}/${branch}`
  await gitExecFileAsync(['check-ref-format', ref], exec)
  await withCheckoutMutation(
    cwd,
    options,
    mode !== 'create' || requireCleanForCreate,
    expectedHead,
    async (head) => {
      if (mode === 'create') {
        await gitExecFileAsync(['switch', '--no-recurse-submodules', '--create', branch], exec)
        return
      }
      if (!head.oid) {
        throw new Error('Make a first commit before switching branches.')
      }
      if (!head.ref) {
        await requireReachableDetachedHead(cwd, options)
      }
      await gitExecFileAsync(['show-ref', '--verify', '--quiet', ref], exec)
      await gitExecFileAsync(
        mode === 'remote'
          ? ['switch', '--no-recurse-submodules', '--track', '--', ref]
          : ['switch', '--no-recurse-submodules', '--no-guess', '--', branch],
        exec
      )
    }
  )
}

export async function runGitGraphCommitAction(
  cwd: string,
  commit: string,
  action: GitGraphCommitAction,
  expectedHead: GitScmHead,
  options: GitCheckoutOptions = {}
): Promise<void> {
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(commit)) {
    throw new Error('Invalid commit ID.')
  }
  const exec = gitOptionsForWorktree(cwd, { ...options, admissionTier: 'interactive' })
  await withCheckoutMutation(cwd, options, true, expectedHead, async (head) => {
    if (action === 'detach') {
      if (!head.ref) {
        await requireReachableDetachedHead(cwd, options)
      }
      await gitExecFileAsync(['switch', '--no-recurse-submodules', '--detach', commit], exec)
      return
    }
    if (!head.ref) {
      throw new Error('Switch to a branch before applying a commit.')
    }
    const { stdout: parents } = await gitExecFileAsync(
      ['rev-list', '--parents', '-n1', commit, '--'],
      exec
    )
    if (parents.trim().split(' ').length > 2) {
      throw new Error(
        'Merge commits require a mainline parent; apply this commit from the terminal.'
      )
    }
    await gitExecFileAsync(
      action === 'revert' ? ['revert', '--no-edit', commit] : ['cherry-pick', commit],
      exec
    )
  })
}
