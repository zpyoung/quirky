import {
  CHECKPOINT_INDEX_CONFIG,
  runCheckpointGit,
  type CheckpointGitTarget
} from './git-checkpoint-env'

const LIST_MAX_BUFFER = 16 * 1024 * 1024

/** Paths from `target.cwd` ignored by the rules on disk now; ignored directories stay one `dir/` entry (`./` for the whole workspace). */
export async function listLiveIgnoredPaths(
  target: CheckpointGitTarget,
  env: NodeJS.ProcessEnv
): Promise<Set<string>> {
  const ignored = await runCheckpointGit(
    target,
    [
      ...CHECKPOINT_INDEX_CONFIG,
      'ls-files',
      '--others',
      '--ignored',
      '--exclude-standard',
      '--directory',
      '-z',
      '--',
      '.'
    ],
    { env, maxBuffer: LIST_MAX_BUFFER }
  )
  return new Set(ignored.stdout.split('\0').filter((entry) => entry.length > 0))
}

/** Whether `relPath` (`dir/` for a directory) is a listed ignored path or lies inside one. */
export function isLiveIgnoredPath(relPath: string, ignoredPaths: ReadonlySet<string>): boolean {
  if (ignoredPaths.has(relPath)) {
    return true
  }
  let slash = relPath.indexOf('/')
  while (slash !== -1) {
    if (ignoredPaths.has(relPath.slice(0, slash + 1))) {
      return true
    }
    slash = relPath.indexOf('/', slash + 1)
  }
  return false
}
