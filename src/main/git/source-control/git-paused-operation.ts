import { createHash } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { lstat, readlink, stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  GIT_PAUSED_OPERATION_ERRORS as errors,
  type GitPausedOperation,
  type GitPausedOperationAction
} from '../../../shared/git-paused-operation'
import { runWithGitOperationLock } from '../../../shared/git-operation-lock'
import type { GitExecOptions } from '../command-runner/git-exec-options'
import { offlineGitEnv } from '../command-runner/git-process-env'
import { gitOptionsForWorktree, type GitRuntimeOptions } from '../git-runtime-options'
import { gitExecFileAsync } from '../runner'
import { gitReportedPath, literalPathspec } from './git-pathspec'
import { runWithGitReadCacheInvalidation } from './git-read-cache-invalidation'
import { resolveGitDir } from './resolve-git-dir'

const RUN_MARKERS = [
  ['rebase', 'rebase-merge/orig-head'],
  ['rebase', 'rebase-apply/orig-head'],
  ['merge', 'MERGE_HEAD'],
  ['cherry-pick', 'CHERRY_PICK_HEAD'],
  ['revert', 'REVERT_HEAD']
] as const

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

async function readWorkingPath(path: string) {
  try {
    return await lstat(path)
  } catch (error) {
    if (typeof error === 'object' && error && 'code' in error && error.code === 'ENOENT') {
      return null
    }
    throw error
  }
}

async function confirmUneditedWorkingFile(
  filePath: string,
  stage: { mode: string; oid: string },
  gitOptions: GitExecOptions
) {
  const absolutePath = join(gitOptions.cwd, filePath)
  const file = await readWorkingPath(absolutePath)
  if (!file) {
    return null
  }
  let oid: string
  if (file.isSymbolicLink() && stage.mode === '120000') {
    const link = await readlink(absolutePath, { encoding: 'buffer' })
    oid = createHash(stage.oid.length === 64 ? 'sha256' : 'sha1')
      .update(`blob ${link.length}\0`)
      .update(link)
      .digest('hex')
  } else if (file.isFile() && stage.mode === (file.mode & 0o100 ? '100755' : '100644')) {
    // Compare raw bytes so clean filters cannot hide edits that deleting this file would lose.
    oid = (
      await gitExecFileAsync(['hash-object', '--no-filters', '--', `./${filePath}`], gitOptions)
    ).stdout.trim()
  } else {
    throw new Error(errors.edited)
  }
  if (oid !== stage.oid) {
    throw new Error(errors.edited)
  }
  return file
}

export async function updateGitPausedOperation(
  worktreePath: string,
  request: GitPausedOperationAction,
  options: GitRuntimeOptions = {}
): Promise<void> {
  const gitDir = await resolveGitDir(worktreePath, options)
  return runWithGitOperationLock(gitDir, options.signal, () =>
    runWithGitReadCacheInvalidation(() => applyPausedOperation(worktreePath, request, options))
  )
}

async function assertNoNewConflictMarkers(
  pathspec: string,
  options: GitExecOptions
): Promise<void> {
  try {
    // Git recognizes conflict-marker-size attributes and skips binary files.
    await gitExecFileAsync(
      ['diff', '--check', '--no-ext-diff', '--no-textconv', '--no-color', 'HEAD', '--', pathspec],
      { ...options, env: offlineGitEnv(options.env) }
    )
  } catch (error) {
    if (
      !(error instanceof Error) ||
      !('code' in error) ||
      error.code !== 2 ||
      !('stdout' in error) ||
      typeof error.stdout !== 'string'
    ) {
      throw error
    }
    if (/^.*:\d+: leftover conflict marker\r?$/m.test(error.stdout)) {
      throw new Error(errors.markers)
    }
  }
}

async function applyPausedOperation(
  worktreePath: string,
  request: GitPausedOperationAction,
  options: GitRuntimeOptions
): Promise<void> {
  const gitOptions = gitOptionsForWorktree(worktreePath, {
    ...options,
    admissionTier: 'interactive'
  })
  const assertSameRun = async (): Promise<void> => {
    const live = await readGitPausedOperation(worktreePath, options)
    if (request.operation?.runId !== live?.runId || request.operation?.kind !== live?.kind) {
      throw new Error(errors.changed)
    }
  }
  const writeOptions = { ...gitOptions, terminationBarrier: true }
  if (!('path' in request)) {
    if (request.action === 'continue') {
      const { stdout } = await gitExecFileAsync(
        ['diff', '--name-only', '--diff-filter=U', '-z'],
        gitOptions
      )
      if (stdout) {
        throw new Error(errors.unresolved)
      }
    }
    await assertSameRun()
    await gitExecFileAsync([request.operation.kind, `--${request.action}`], {
      ...writeOptions,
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
  if (request.action === 'mark-resolved') {
    let hasWorkingStage = false
    for (const record of records) {
      const separator = record.indexOf('\t')
      if (record.slice(separator + 1) !== reportedPath) {
        throw new Error(errors.multiplePaths)
      }
      const [mode, , indexStage] = record.slice(0, separator).split(' ')
      if (mode === '160000') {
        throw new Error(errors.submodule)
      }
      hasWorkingStage ||= indexStage === '2' || indexStage === '3'
    }
    if (records.length === 0) {
      throw new Error(errors.notUnmerged)
    }
    const absolutePath = join(worktreePath, reportedPath)
    const file = await readWorkingPath(absolutePath)
    if (file && !file.isFile() && !file.isSymbolicLink()) {
      throw new Error(errors.replaced)
    }
    if (!file && hasWorkingStage) {
      throw new Error(errors.missing)
    }
    if (file?.isFile()) {
      await assertNoNewConflictMarkers(pathspec, gitOptions)
    }
    await assertSameRun()
    await gitExecFileAsync(['add', '--', pathspec], {
      ...writeOptions,
      canStart: () => {
        const current = lstatSync(absolutePath, { throwIfNoEntry: false })
        if (
          file
            ? !current ||
              file.dev !== current.dev ||
              file.ino !== current.ino ||
              file.ctimeMs !== current.ctimeMs ||
              file.mtimeMs !== current.mtimeMs ||
              file.size !== current.size
            : !!current
        ) {
          throw new Error(errors.replaced)
        }
        return true
      }
    })
    return
  }
  let stage: { index: '2' | '3'; mode: string; oid: string } | undefined
  let hasBase = false
  for (const record of records) {
    const separator = record.indexOf('\t')
    if (record.slice(separator + 1) !== reportedPath) {
      throw new Error(errors.multiplePaths)
    }
    const [mode, oid, indexStage] = record.slice(0, separator).split(' ')
    if (!mode || !oid) {
      throw new Error(errors.notDeleteModify)
    }
    if (mode === '160000') {
      throw new Error(errors.submodule)
    }
    hasBase ||= indexStage === '1'
    if (indexStage === '2' || indexStage === '3') {
      if (stage !== undefined) {
        throw new Error(errors.notDeleteModify)
      }
      stage = { index: indexStage, mode, oid }
    }
  }
  if (!stage || !hasBase) {
    throw new Error(errors.notDeleteModify)
  }
  if (request.action === 'accept-deletion') {
    const before = await confirmUneditedWorkingFile(reportedPath, stage, gitOptions)
    await assertSameRun()
    const absolutePath = join(worktreePath, reportedPath)
    await gitExecFileAsync(['rm', '-f', '--', pathspec], {
      ...writeOptions,
      canStart: () => {
        // Git admission can wait; do not delete a file rewritten after we hashed it.
        const current = lstatSync(absolutePath, { throwIfNoEntry: false })
        const changed =
          before === null
            ? current !== undefined
            : !current ||
              current.dev !== before.dev ||
              current.ino !== before.ino ||
              current.mode !== before.mode ||
              current.size !== before.size ||
              current.mtimeMs !== before.mtimeMs ||
              current.ctimeMs !== before.ctimeMs
        if (changed) {
          throw new Error(errors.edited)
        }
        return true
      }
    })
    return
  }
  const workingFile = await readWorkingPath(join(worktreePath, reportedPath))
  if (workingFile && !workingFile.isFile() && !workingFile.isSymbolicLink()) {
    throw new Error(errors.replaced)
  }
  await assertSameRun()
  if (!workingFile) {
    await gitExecFileAsync(
      ['checkout', stage.index === '2' ? '--ours' : '--theirs', '--', pathspec],
      writeOptions
    )
  }
  await gitExecFileAsync(['add', '--', pathspec], writeOptions)
}
