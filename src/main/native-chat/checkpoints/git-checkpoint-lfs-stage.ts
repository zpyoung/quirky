import { lstat } from 'node:fs/promises'
import path from 'node:path'
import { gitStreamStdout } from '../../git/command-runner/git-stream-stdout'
import {
  CHECKPOINT_INDEX_CONFIG,
  runCheckpointGit,
  type CheckpointGitTarget
} from './git-checkpoint-env'
import {
  disableLfsFilterConfigArgs,
  isGitAttributesPath,
  listLfsFilteredPaths
} from './git-checkpoint-lfs-filters'
import { resolveContainedHostTarget } from './git-checkpoint-path-containment'

type DirtyStatusEntry = {
  relFromTop: string
  deletedInWorktree: boolean
  untracked: boolean
}

async function streamDirtyStatusEntries(input: {
  target: CheckpointGitTarget
  lfsFilters: readonly string[]
  env: NodeJS.ProcessEnv
  includeUntracked: boolean
}): Promise<DirtyStatusEntry[]> {
  const entries: DirtyStatusEntry[] = []
  let buffer = ''
  const consume = (record: string) => {
    if (record.length < 4) {
      return
    }
    const xy = record.slice(0, 2)
    if (xy === '??' || xy[1] !== ' ') {
      const relFromTop = record.slice(3)
      if (relFromTop) {
        entries.push({
          relFromTop,
          deletedInWorktree: xy[1] === 'D',
          untracked: xy === '??'
        })
      }
    }
  }
  await gitStreamStdout(
    [
      ...CHECKPOINT_INDEX_CONFIG,
      '-c',
      'core.autocrlf=false',
      '-c',
      'core.safecrlf=false',
      ...disableLfsFilterConfigArgs(input.lfsFilters),
      'status',
      '--porcelain=v1',
      '-z',
      '--no-renames',
      input.includeUntracked ? '--untracked-files=all' : '--untracked-files=no',
      '--ignore-submodules=dirty',
      '--',
      '.'
    ],
    {
      cwd: input.target.cwd,
      ...(input.target.signal ? { signal: input.target.signal } : {}),
      ...(input.target.timeoutMs !== undefined ? { timeoutMs: input.target.timeoutMs } : {}),
      env: input.env,
      admissionTier: 'interactive',
      onStdout: (chunk) => {
        buffer += chunk
        let nul = buffer.indexOf('\0')
        while (nul !== -1) {
          consume(buffer.slice(0, nul))
          buffer = buffer.slice(nul + 1)
          nul = buffer.indexOf('\0')
        }
        return undefined
      }
    }
  )
  if (buffer.length > 0) {
    consume(buffer)
  }
  return entries
}

function isUnmatchedPathspecError(error: unknown): boolean {
  const stderr =
    typeof error === 'object' && error !== null && 'stderr' in error ? String(error.stderr) : ''
  const message = error instanceof Error ? `${error.message} ${stderr}` : String(error)
  return /pathspec .+ did not match any files/i.test(message)
}

function lfsSafeStageArgs(privateLfs: string, lfsFilters: readonly string[]): string[] {
  return [
    ...CHECKPOINT_INDEX_CONFIG,
    '-c',
    'core.autocrlf=false',
    '-c',
    'core.safecrlf=false',
    '-c',
    `lfs.storage=${privateLfs}`,
    ...disableLfsFilterConfigArgs(lfsFilters)
  ]
}

/** Stage exactly `paths`, relative to the repository root, even if ignored, without running LFS clean filters. */
export async function stageIgnoredFilesLfsSafe(input: {
  target: CheckpointGitTarget
  topLevel: string
  privateLfs: string
  paths: readonly string[]
  lfsFilters: readonly string[]
  env: NodeJS.ProcessEnv
}): Promise<void> {
  const topTarget: CheckpointGitTarget = { ...input.target, cwd: input.topLevel }
  // `git add -f` takes quadratic time in the number of pathspecs, so a newly ignored node_modules would time out.
  const stage = async (paths: readonly string[]) => {
    if (paths.length > 0) {
      await runCheckpointGit(
        topTarget,
        [
          ...lfsSafeStageArgs(input.privateLfs, input.lfsFilters),
          'update-index',
          '--add',
          '--replace',
          '--remove',
          '-z',
          '--stdin'
        ],
        { env: input.env, stdin: `${paths.join('\0')}\0` }
      )
    }
  }
  // Attributes go first because the LFS lookup reads them from the index.
  await stage(input.paths.filter(isGitAttributesPath))
  const payloadPaths = input.paths.filter((entry) => !isGitAttributesPath(entry))
  const lfsPaths = await listLfsFilteredPaths(topTarget, payloadPaths, input.lfsFilters, {
    cached: true,
    env: input.env
  })
  await stage(payloadPaths.filter((entry) => !lfsPaths.has(entry)))
}

/**
 * Stage workspace files without running LFS clean filters or writing `.git/lfs/objects`.
 * Applies `.gitattributes` updates/deletions to the scratch index first so classification matches
 * `--cached` restore, removes dir-replaced file entries via `update-index --force-remove` without
 * recursing into LFS children, and retries once if an untracked file disappears mid-capture.
 */
export async function stageCheckpointFilesLfsSafe(input: {
  target: CheckpointGitTarget
  topLevel: string
  privateLfs: string
  sparseCheckout: boolean
  updateOnly: boolean
  exclusions: readonly string[]
  lfsFilters: readonly string[]
  env: NodeJS.ProcessEnv
  terminationBarrier?: boolean
}): Promise<void> {
  const opts = {
    env: input.env,
    ...(input.terminationBarrier ? { terminationBarrier: true } : {})
  }
  const addFlags = [...(input.sparseCheckout ? ['--sparse'] : []), input.updateOnly ? '-u' : '-A']
  if (input.lfsFilters.length === 0) {
    const baseArgs = [...lfsSafeStageArgs(input.privateLfs, input.lfsFilters), 'add', ...addFlags]
    const args =
      input.exclusions.length === 0
        ? [...baseArgs, '--', '.']
        : [...baseArgs, '--pathspec-from-file=-', '--pathspec-file-nul']
    await runCheckpointGit(input.target, args, {
      ...opts,
      ...(input.exclusions.length > 0
        ? { stdin: `${['.', ...input.exclusions].join('\0')}\0` }
        : {})
    })
    return
  }
  const topTarget: CheckpointGitTarget = {
    ...input.target,
    cwd: input.topLevel
  }
  const noLfsArgs = lfsSafeStageArgs(input.privateLfs, input.lfsFilters)
  for (let attempt = 0; attempt < 2; attempt++) {
    const dirty = await streamDirtyStatusEntries({
      target: input.target,
      lfsFilters: input.lfsFilters,
      env: input.env,
      includeUntracked: !input.updateOnly
    })
    if (dirty.length === 0) {
      return
    }
    const deletedAttrs: string[] = []
    const liveAttrs: string[] = []
    const payloadEntries: DirtyStatusEntry[] = []
    for (const entry of dirty) {
      if (isGitAttributesPath(entry.relFromTop)) {
        if (entry.deletedInWorktree) {
          deletedAttrs.push(entry.relFromTop)
        } else {
          liveAttrs.push(entry.relFromTop)
        }
      } else {
        payloadEntries.push(entry)
      }
    }
    if (deletedAttrs.length > 0) {
      await runCheckpointGit(
        topTarget,
        [...CHECKPOINT_INDEX_CONFIG, 'update-index', '--force-remove', '-z', '--stdin'],
        { ...opts, stdin: `${deletedAttrs.join('\0')}\0` }
      )
    }
    if (liveAttrs.length > 0) {
      try {
        await runCheckpointGit(
          topTarget,
          [...noLfsArgs, 'add', ...addFlags, '--pathspec-from-file=-', '--pathspec-file-nul'],
          { ...opts, stdin: `${liveAttrs.map((p) => `:(top,literal)${p}`).join('\0')}\0` }
        )
      } catch (error) {
        if (attempt === 0 && isUnmatchedPathspecError(error)) {
          continue
        }
        throw error
      }
    }
    if (payloadEntries.length === 0) {
      return
    }
    const lfsPaths = await listLfsFilteredPaths(
      topTarget,
      payloadEntries.map((e) => e.relFromTop),
      input.lfsFilters,
      { cached: true, env: input.env }
    )
    const indexRemovals: string[] = []
    const stagePaths: string[] = []
    for (const entry of payloadEntries) {
      const resolved = resolveContainedHostTarget(input.topLevel, entry.relFromTop)
      const isDir = resolved
        ? await lstat(resolved.hostPath)
            .then((info) => info.isDirectory())
            .catch(() => false)
        : false
      if (isDir) {
        if (entry.deletedInWorktree) {
          indexRemovals.push(entry.relFromTop)
        } else if (
          !entry.untracked &&
          resolved &&
          (await lstat(path.join(resolved.hostPath, '.git')).then(
            () => true,
            () => false
          ))
        ) {
          // Preserve tracked submodule gitlink commit updates without recursing into ordinary directories.
          stagePaths.push(entry.relFromTop)
        }
        continue
      }
      if (!lfsPaths.has(entry.relFromTop)) {
        stagePaths.push(entry.relFromTop)
      }
    }
    if (indexRemovals.length > 0) {
      await runCheckpointGit(
        topTarget,
        [...CHECKPOINT_INDEX_CONFIG, 'update-index', '--force-remove', '-z', '--stdin'],
        { ...opts, stdin: `${indexRemovals.join('\0')}\0` }
      )
    }
    if (stagePaths.length === 0) {
      return
    }
    try {
      const pathspecs = [...stagePaths.map((p) => `:(top,literal)${p}`), ...input.exclusions]
      await runCheckpointGit(
        input.target,
        [...noLfsArgs, 'add', ...addFlags, '--pathspec-from-file=-', '--pathspec-file-nul'],
        { ...opts, stdin: `${pathspecs.join('\0')}\0` }
      )
      return
    } catch (error) {
      if (attempt === 0 && isUnmatchedPathspecError(error)) {
        continue
      }
      throw error
    }
  }
}
