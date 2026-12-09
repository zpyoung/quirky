import { createHash } from 'node:crypto'
import { lstat, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  GitPausedOperation,
  GitPausedOperationAction
} from '../../../shared/git-paused-operation'
import { gitOptionsForWorktree, type GitRuntimeOptions } from '../git-runtime-options'
import { gitExecFileAsync } from '../runner'
import { gitReportedPath, literalPathspec } from './git-pathspec'
import { runWithGitReadCacheInvalidation } from './git-read-cache-invalidation'
import { resolveGitDir } from './resolve-git-dir'

const RUN_MARKERS = [
  ['rebase', 'rebase-merge/orig-head'],
  ['rebase', 'rebase-apply/orig-head'],
  ['merge', 'MERGE_HEAD'],
  ['cherry-pick', 'CHERRY_PICK_HEAD']
] as const

const updatesInFlight = new Set<string>()

async function statIfPresent(path: string) {
  try {
    return await stat(path, { bigint: true })
  } catch (error) {
    if (typeof error === 'object' && error && 'code' in error && error.code === 'ENOENT') {
      return null
    }
    throw error
  }
}

export async function readGitPausedOperation(
  worktreePath: string,
  options: GitRuntimeOptions = {}
): Promise<GitPausedOperation | null> {
  const gitDir = await resolveGitDir(worktreePath, options)
  const markers = await Promise.all(
    RUN_MARKERS.map(([, marker]) => statIfPresent(join(gitDir, marker)))
  )
  for (const [index, [kind, marker]] of RUN_MARKERS.entries()) {
    const info = markers[index]
    if (info) {
      // The rebase's orig-head file persists across steps; ctime also fences filesystems without birth time.
      const runId = createHash('sha256')
        .update(`${gitDir}\0${marker}\0${info.dev}:${info.ino}:${info.birthtimeNs}:${info.ctimeNs}`)
        .digest('hex')
      return { kind, runId }
    }
  }
  return null
}

export async function updateGitPausedOperation(
  worktreePath: string,
  request: GitPausedOperationAction,
  options: GitRuntimeOptions = {}
): Promise<void> {
  const gitDir = await resolveGitDir(worktreePath, options)
  if (updatesInFlight.has(gitDir)) {
    throw new Error('A paused Git operation is already being updated.')
  }
  updatesInFlight.add(gitDir)
  const gitOptions = gitOptionsForWorktree(worktreePath, {
    ...options,
    admissionTier: 'interactive'
  })
  const assertSameRun = async (): Promise<void> => {
    const live = await readGitPausedOperation(worktreePath, options)
    if (request.operation?.runId !== live?.runId || request.operation?.kind !== live?.kind) {
      throw new Error('The Git operation changed. Review its current state before trying again.')
    }
  }
  return runWithGitReadCacheInvalidation(async () => {
    if (!('path' in request)) {
      if (request.action === 'continue') {
        const { stdout } = await gitExecFileAsync(
          ['diff', '--name-only', '--diff-filter=U', '-z'],
          gitOptions
        )
        if (stdout) {
          throw new Error('Resolve and stage the remaining conflicts before continuing.')
        }
      }
      await assertSameRun()
      await gitExecFileAsync([request.operation.kind, `--${request.action}`], {
        ...gitOptions,
        terminationBarrier: true,
        env: { ...process.env, GIT_EDITOR: 'true' }
      })
      return
    }

    const pathspec = literalPathspec(request.path, options)
    const reportedPath = gitReportedPath(request.path, options)
    const { stdout } = await gitExecFileAsync(
      ['ls-files', '--unmerged', '-z', '--', pathspec],
      gitOptions
    )
    const records = stdout.split('\0').filter(Boolean)
    let stage: '2' | '3' | undefined
    let hasBase = false
    for (const record of records) {
      const separator = record.indexOf('\t')
      if (record.slice(separator + 1) !== reportedPath) {
        throw new Error('Only a single conflicted file can be resolved.')
      }
      const indexStage = record[separator - 1]
      if (record.startsWith('160000 ')) {
        throw new Error('Resolve submodule conflicts directly in Git.')
      }
      hasBase ||= indexStage === '1'
      if (indexStage === '2' || indexStage === '3') {
        if (stage !== undefined) {
          throw new Error('This file no longer has a delete/modify conflict.')
        }
        stage = indexStage
      }
    }
    if (!stage || !hasBase) {
      throw new Error('This file no longer has a delete/modify conflict.')
    }
    await assertSameRun()
    if (request.action === 'accept-deletion') {
      await gitExecFileAsync(['rm', '-f', '--', pathspec], gitOptions)
      return
    }
    try {
      const workingFile = await lstat(join(worktreePath, request.path))
      if (!workingFile.isFile() && !workingFile.isSymbolicLink()) {
        throw new Error('The conflicted path has been replaced. Resolve it directly in Git.')
      }
    } catch (error) {
      if (!(typeof error === 'object' && error && 'code' in error && error.code === 'ENOENT')) {
        throw error
      }
      await gitExecFileAsync(
        ['checkout', stage === '2' ? '--ours' : '--theirs', '--', pathspec],
        gitOptions
      )
    }
    await gitExecFileAsync(['add', '--', pathspec], gitOptions)
  }).finally(() => updatesInFlight.delete(gitDir))
}
