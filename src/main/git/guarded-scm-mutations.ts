import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { GitGraphCommitAction } from '../../shared/git-graph-types'
import { runWithGitOperationLock } from '../../shared/git-operation-lock'
import { gitOptionsForWorktree, type GitRuntimeOptions } from './git-runtime-options'
import { gitExecFileAsync, gitOptionalLocksDisabledEnv, gitStreamStdout } from './runner'
import { resolveGitDir } from './source-control/resolve-git-dir'
import { runWithGitReadCacheInvalidation } from './source-control/git-read-cache-invalidation'
import { readGitGraphHead } from './git-graph'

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

async function withCleanCheckout<T>(
  cwd: string,
  options: GitRuntimeOptions,
  run: () => Promise<T>
): Promise<T> {
  const execution = gitOptionsForWorktree(cwd, { ...options, admissionTier: 'interactive' })
  const gitDir = await resolveGitDir(cwd, options)
  return runWithGitOperationLock(gitDir, options.signal, async () => {
    const paused = await Promise.all(
      pausedMarkers.map((marker) => markerExists(join(gitDir, marker)))
    )
    if (paused.includes(true)) {
      throw new Error(
        'Finish or abort the Git operation in progress before changing this checkout.'
      )
    }
    const { stoppedEarly: dirty } = await gitStreamStdout(
      ['status', '--porcelain=v1', '-z', '--untracked-files=normal', '--ignore-submodules=none'],
      { ...execution, env: gitOptionalLocksDisabledEnv(), onStdout: (chunk) => chunk.length > 0 }
    )
    if (dirty) {
      throw new Error(
        'Commit, stash, or discard uncommitted changes before changing this checkout.'
      )
    }
    return runWithGitReadCacheInvalidation(run)
  })
}

async function requireReachableDetachedHead(
  cwd: string,
  options: GitRuntimeOptions
): Promise<void> {
  const exec = gitOptionsForWorktree(cwd, options)
  try {
    await gitExecFileAsync(['symbolic-ref', '--quiet', 'HEAD'], exec)
    return
  } catch (error) {
    if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 1) {
      throw error
    }
  }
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
    exec
  )
  if (!anchors.trim()) {
    throw new Error('Create a branch to keep the commits on this detached HEAD before leaving it.')
  }
}

export async function switchGitScmBranch(
  cwd: string,
  branch: string,
  mode: 'local' | 'remote' | 'create',
  options: GitRuntimeOptions = {}
): Promise<void> {
  if (!branch || branch.startsWith('-') || branch === 'HEAD') {
    throw new Error('Enter a valid branch name.')
  }
  const exec = gitOptionsForWorktree(cwd, { ...options, admissionTier: 'interactive' })
  const ref = `${mode === 'remote' ? 'refs/remotes' : 'refs/heads'}/${branch}`
  await gitExecFileAsync(['check-ref-format', ref], exec)
  await withCleanCheckout(cwd, options, async () => {
    if (mode === 'create') {
      await gitExecFileAsync(['switch', '--no-recurse-submodules', '--create', branch], exec)
      return
    }
    if (!(await readGitGraphHead(cwd, options))) {
      throw new Error('Make a first commit before switching branches.')
    }
    await requireReachableDetachedHead(cwd, options)
    await gitExecFileAsync(['show-ref', '--verify', '--quiet', ref], exec)
    await gitExecFileAsync(
      mode === 'remote'
        ? ['switch', '--no-recurse-submodules', '--track', '--', ref]
        : ['switch', '--no-recurse-submodules', '--no-guess', '--', branch],
      exec
    )
  })
}

export async function runGitGraphCommitAction(
  cwd: string,
  commit: string,
  action: GitGraphCommitAction,
  options: GitRuntimeOptions = {}
): Promise<void> {
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(commit)) {
    throw new Error('Invalid commit ID.')
  }
  const exec = gitOptionsForWorktree(cwd, { ...options, admissionTier: 'interactive' })
  await withCleanCheckout(cwd, options, async () => {
    if (action === 'detach') {
      await requireReachableDetachedHead(cwd, options)
      await gitExecFileAsync(['switch', '--no-recurse-submodules', '--detach', commit], exec)
      return
    }
    try {
      await gitExecFileAsync(['symbolic-ref', '--quiet', 'HEAD'], exec)
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 1) {
        throw new Error('Switch to a branch before applying a commit.')
      }
      throw error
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
