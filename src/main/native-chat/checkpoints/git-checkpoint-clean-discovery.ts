import { lstat } from 'node:fs/promises'
import { decodeGitCQuotedPath } from '../../../shared/git-cquoted-path'
import { selectCleanDirectoryTargets } from './git-checkpoint-clean-selection'
import { runCheckpointGit, type CheckpointGitTarget } from './git-checkpoint-env'
import {
  chunkPathspecs,
  isCaseVariantGitAttributesPath,
  listUnionLfsFilteredPaths
} from './git-checkpoint-lfs-filters'
import { isEffectiveGitAttributesPath } from './git-checkpoint-live-attributes'
import { isLiveIgnoredPath } from './git-checkpoint-live-ignored-paths'
import { resolveContainedHostTarget } from './git-checkpoint-path-containment'

export { selectCleanDirectoryTargets } from './git-checkpoint-clean-selection'

const LIST_MAX_BUFFER = 16 * 1024 * 1024
const EXCLUDE_PATHSPECS_MAX_BYTES = 128 * 1024

export async function listCleanDryRunCandidates(
  target: CheckpointGitTarget,
  env: NodeJS.ProcessEnv
): Promise<string[]> {
  const dryRun = await runCheckpointGit(
    target,
    ['-c', 'core.quotepath=false', 'clean', '-fdn', '--', '.'],
    { env: { ...env, LC_ALL: 'C' }, allowNonZeroExit: true, maxBuffer: LIST_MAX_BUFFER }
  )
  if (dryRun.exitCode !== 0) {
    throw new Error(dryRun.stderr.trim() || 'Could not inspect untracked files during restore.')
  }
  const candidates: string[] = []
  for (const line of dryRun.stdout.split(/\r?\n/)) {
    const match = /^Would remove (.+)$/.exec(line)
    if (!match?.[1]) {
      continue
    }
    const decoded = decodeGitCQuotedPath(match[1])
    if (decoded.includes('\uFFFD')) {
      throw new Error('Cannot restore checkpoint with non-UTF-8 untracked path names.')
    }
    const hadDotSlash = decoded.startsWith('./')
    const stripped = hadDotSlash ? decoded.replace(/^(?:\.\/)+/, '') : decoded
    if (!stripped || stripped === '.') {
      candidates.push('./')
      continue
    }
    if (hadDotSlash && !stripped.endsWith('/')) {
      // In wholly untracked subdirectories, git emits `./sub` without a trailing `/` for directories.
      const resolved = resolveContainedHostTarget(target.cwd, stripped)
      if (resolved) {
        try {
          if ((await lstat(resolved.hostPath)).isDirectory()) {
            candidates.push(`${stripped}/`)
            continue
          }
        } catch (error) {
          const code =
            typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
          if (code !== 'ENOENT' && code !== 'ENOTDIR') {
            throw error
          }
        }
      }
    }
    candidates.push(stripped)
  }
  return candidates
}

async function listUntrackedFilesInDirectories(
  target: CheckpointGitTarget,
  env: NodeJS.ProcessEnv,
  dirCandidates: readonly string[],
  liveIgnoredPaths: ReadonlySet<string> = new Set()
): Promise<string[]> {
  const dirFiles: string[] = []
  const pathspecs = dirCandidates.map((dir) => {
    const stripped = dir.replace(/^(?:\.\/)+/, '').replace(/\/+$/, '')
    return !stripped || stripped === '.' ? '.' : `:(literal)${stripped}`
  })
  const ignoredDirs = [...liveIgnoredPaths].filter(
    (entry) =>
      entry.endsWith('/') && dirCandidates.some((dir) => dir === '.' || entry.startsWith(dir))
  )
  // Keeps trees like node_modules out of the listing; callers still filter, so the byte cap is safe.
  const [excludes = []] = chunkPathspecs(
    ignoredDirs.map((dir) => `:(exclude,literal)${dir.slice(0, -1)}`),
    EXCLUDE_PATHSPECS_MAX_BYTES
  )
  const chunks = chunkPathspecs(pathspecs)
  for (const chunk of chunks) {
    const result = await runCheckpointGit(
      target,
      ['ls-files', '--others', '--exclude-standard', '-z', '--', ...chunk, ...excludes],
      { env, allowNonZeroExit: true, maxBuffer: LIST_MAX_BUFFER }
    )
    if (result.exitCode !== 0) {
      throw new Error(
        result.stderr.trim() || 'Could not inspect untracked directories during restore.'
      )
    }
    for (const entry of result.stdout.split('\0')) {
      if (entry.length > 0 && !entry.endsWith('/')) {
        dirFiles.push(entry)
      }
    }
  }
  return dirFiles
}

async function collectEffectiveAttrPaths(
  cwd: string,
  paths: readonly string[]
): Promise<Set<string>> {
  const effective = new Set<string>()
  for (const file of paths) {
    if (isCaseVariantGitAttributesPath(file) && (await isEffectiveGitAttributesPath(cwd, file))) {
      effective.add(file)
    }
  }
  return effective
}

async function listProtectedLfsPaths(
  target: CheckpointGitTarget,
  paths: readonly string[],
  lfsFilters: readonly string[],
  env: NodeJS.ProcessEnv,
  effectiveAttrPaths: ReadonlySet<string>,
  liveAttrsEnv?: NodeJS.ProcessEnv,
  liveAttrsGitArgs?: readonly string[],
  syncLiveAttributes?: (attrPathsFromCwd: readonly string[]) => Promise<void>
): Promise<Set<string>> {
  const combined = await listUnionLfsFilteredPaths({
    target,
    paths,
    lfsFilters,
    env,
    liveAttrsEnv,
    liveAttrsGitArgs,
    syncLiveAttributes
  })
  for (const attrPath of effectiveAttrPaths) {
    combined.delete(attrPath)
  }
  return combined
}

/** Drop candidates ignored before the restore, splitting directories that mix them with removable files. */
async function omitLiveIgnoredCandidates(
  target: CheckpointGitTarget,
  env: NodeJS.ProcessEnv,
  candidates: readonly string[],
  liveIgnoredPaths: ReadonlySet<string>
): Promise<{ candidates: string[]; skippedIgnored: boolean }> {
  const removable = candidates.filter((entry) => !isLiveIgnoredPath(entry, liveIgnoredPaths))
  const dirs = removable.filter((entry) => entry.endsWith('/'))
  const wholeDirs = new Set(selectCleanDirectoryTargets(dirs, [], liveIgnoredPaths).wholeDirs)
  const mixedDirs = new Set(dirs.filter((dir) => !wholeDirs.has(dir)))
  if (mixedDirs.size === 0) {
    return { candidates: removable, skippedIgnored: removable.length < candidates.length }
  }
  const mixedFiles = await listUntrackedFilesInDirectories(
    target,
    env,
    [...mixedDirs],
    liveIgnoredPaths
  )
  return {
    candidates: [
      ...removable.filter((entry) => !mixedDirs.has(entry)),
      ...mixedFiles.filter((file) => !isLiveIgnoredPath(file, liveIgnoredPaths))
    ],
    skippedIgnored: true
  }
}

/** Discover untracked paths to clean while validating path safety (when moving on host) and preserving live-ignored and LFS-filtered files. */
export async function discoverCleanTargetsPreservingLfs(input: {
  target: CheckpointGitTarget
  env: NodeJS.ProcessEnv
  lfsFilters: readonly string[]
  protectedLfsPaths?: Set<string>
  /** Ignored before the restore, so no undo snapshot holds them. */
  liveIgnoredPaths?: ReadonlySet<string>
  liveAttrsEnv?: NodeJS.ProcessEnv
  liveAttrsGitArgs?: readonly string[]
  syncLiveAttributes?: (attrPathsFromCwd: readonly string[]) => Promise<void>
  validateHostPaths?: boolean
}): Promise<{ targets: string[]; skippedProtected: boolean; attrPaths: string[] }> {
  const liveIgnoredPaths = input.liveIgnoredPaths ?? new Set<string>()
  if (liveIgnoredPaths.has('./')) {
    return { targets: [], skippedProtected: true, attrPaths: [] }
  }
  let candidates = await listCleanDryRunCandidates(input.target, input.env)
  if (candidates.includes('./')) {
    // Expand root marker (e.g. Git 2.25 in wholly untracked subdirs) into contained files before host-path validation.
    const expanded = await listUntrackedFilesInDirectories(
      input.target,
      input.env,
      ['.'],
      liveIgnoredPaths
    )
    candidates = [...new Set(expanded)]
  }
  const unignored = await omitLiveIgnoredCandidates(
    input.target,
    input.env,
    candidates,
    liveIgnoredPaths
  )
  candidates = unignored.candidates
  const shouldValidate = input.validateHostPaths !== false
  if (shouldValidate) {
    for (const candidate of candidates) {
      if (!resolveContainedHostTarget(input.target.cwd, candidate)) {
        throw new Error(`Could not move untracked path during restore: ${candidate}`)
      }
    }
  }
  const protectedLfs = input.protectedLfsPaths
  if (input.lfsFilters.length === 0 && (!protectedLfs || protectedLfs.size === 0)) {
    return { targets: candidates, skippedProtected: unignored.skippedIgnored, attrPaths: [] }
  }
  const fileCandidates: string[] = []
  const dirCandidates: string[] = []
  for (const candidate of candidates) {
    if (candidate.endsWith('/')) {
      dirCandidates.push(candidate)
    } else {
      fileCandidates.push(candidate)
    }
  }
  const targets: string[] = []
  const attrPaths: string[] = []
  let skippedProtected = unignored.skippedIgnored
  const fileAttrs = await collectEffectiveAttrPaths(input.target.cwd, fileCandidates)
  const lfsFiles = await listProtectedLfsPaths(
    input.target,
    fileCandidates,
    input.lfsFilters,
    input.env,
    fileAttrs,
    input.liveAttrsEnv,
    input.liveAttrsGitArgs,
    input.syncLiveAttributes
  )
  for (const file of fileCandidates) {
    if (fileAttrs.has(file)) {
      attrPaths.push(file)
      targets.push(file)
    } else if (lfsFiles.has(file) || protectedLfs?.has(file)) {
      protectedLfs?.add(file)
      skippedProtected = true
    } else {
      targets.push(file)
    }
  }
  if (dirCandidates.length > 0) {
    const dirFiles = await listUntrackedFilesInDirectories(input.target, input.env, dirCandidates)
    const dirAttrs = await collectEffectiveAttrPaths(input.target.cwd, dirFiles)
    for (const file of dirAttrs) {
      attrPaths.push(file)
    }
    const lfsInDirs = await listProtectedLfsPaths(
      input.target,
      dirFiles,
      input.lfsFilters,
      input.env,
      dirAttrs,
      input.liveAttrsEnv,
      input.liveAttrsGitArgs,
      input.syncLiveAttributes
    )
    const allProtectedInDirs = new Set(lfsInDirs)
    if (protectedLfs) {
      for (const file of dirFiles) {
        if (!dirAttrs.has(file) && protectedLfs.has(file)) {
          allProtectedInDirs.add(file)
        }
      }
      for (const file of lfsInDirs) {
        protectedLfs.add(file)
      }
    }
    if (allProtectedInDirs.size === 0) {
      for (const dir of dirCandidates) {
        targets.push(dir)
      }
    } else {
      skippedProtected = true
      const { wholeDirs, mixedFiles } = selectCleanDirectoryTargets(
        dirCandidates,
        dirFiles,
        allProtectedInDirs
      )
      for (const dir of wholeDirs) {
        targets.push(dir)
      }
      for (const file of mixedFiles) {
        if (shouldValidate && !resolveContainedHostTarget(input.target.cwd, file)) {
          throw new Error(`Could not move untracked path during restore: ${file}`)
        }
        targets.push(file)
      }
    }
  }
  return { targets, skippedProtected, attrPaths }
}
