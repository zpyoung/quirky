import { lstat, readlink, realpath } from 'node:fs/promises'
import path from 'node:path'
import type { CheckpointGitTarget } from './git-checkpoint-env'
import { isCaseVariantGitAttributesPath, isGitAttributesPath } from './git-checkpoint-lfs-filters'
import {
  isHostPathContainedIn,
  resolveContainedHostTarget
} from './git-checkpoint-path-containment'
import { resolveCheckpointGitCommonDir } from './git-checkpoint-repo-probe'

export const MAX_SYMLINK_EXPANSIONS = 40

export type WorktreeRootBounds = {
  realTopLevel: string
  realCommonDir: string | null
}

export type SymlinkChainInfo = {
  finalPath: string
  exists: boolean
  symlinkHops: string[]
  expansions: number
  entrySegments: string[] | null
  stoppedAtEntryRoot: boolean
}

export type InspectSymlinkChainOptions = {
  entryRoot?: WorktreeRootBounds
  stopAtEntryRoot?: boolean
  maxExpansions?: number
}

export function fsErrorCode(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
}

export function isAbsentFsError(error: unknown): boolean {
  const code = fsErrorCode(error)
  return code === 'ENOENT' || code === 'ENOTDIR'
}

export function canonicalGitAttributesIndexPath(relPath: string): string {
  return relPath.replace(/(^|\/)\.gitattributes$/i, '$1.gitattributes')
}

export async function statIfPresent(hostPath: string) {
  try {
    return await lstat(hostPath, { bigint: true })
  } catch (error) {
    if (isAbsentFsError(error)) {
      return null
    }
    throw error
  }
}

async function isSameInode(pathA: string, pathB: string): Promise<boolean> {
  const [infoA, infoB] = await Promise.all([statIfPresent(pathA), statIfPresent(pathB)])
  return Boolean(
    infoA && infoB && infoA.ino !== 0n && infoA.dev === infoB.dev && infoA.ino === infoB.ino
  )
}

async function isAliasOfGitDir(
  entryRoot: WorktreeRootBounds,
  candidateStep: string
): Promise<boolean> {
  if (
    path.dirname(candidateStep) !== entryRoot.realTopLevel ||
    path.basename(candidateStep) === '.git'
  ) {
    return false
  }
  return isSameInode(candidateStep, path.join(entryRoot.realTopLevel, '.git'))
}

/** True for `.gitattributes`, or a case-variant (e.g. `.GitAttributes`) only when both names share the same inode on a case-insensitive filesystem. */
export async function isEffectiveGitAttributesPath(
  baseDir: string,
  relPath: string
): Promise<boolean> {
  if (isGitAttributesPath(relPath)) {
    return true
  }
  if (!isCaseVariantGitAttributesPath(relPath)) {
    return false
  }
  const indexPath = canonicalGitAttributesIndexPath(relPath)
  const resolved = resolveContainedHostTarget(baseDir, relPath)
  const canonicalResolved = resolveContainedHostTarget(baseDir, indexPath)
  return Boolean(
    resolved &&
    canonicalResolved &&
    (await isSameInode(resolved.hostPath, canonicalResolved.hostPath))
  )
}

async function canonicalizeParent(hostPath: string): Promise<string> {
  const dir = path.dirname(hostPath)
  return realpath(dir).catch(() => dir)
}

/** Walk path segments hop-by-hop (without lexically collapsing `symlink/..`) so every intermediate symlink hop is inspected. */
export async function inspectSymlinkChain(
  hostPath: string,
  options: InspectSymlinkChainOptions = {}
): Promise<SymlinkChainInfo> {
  const maxExpansions = options.maxExpansions ?? MAX_SYMLINK_EXPANSIONS
  const entryRoot = options.entryRoot
  const stopAtEntryRoot = Boolean(options.stopAtEntryRoot && entryRoot)
  const initial = path.parse(hostPath).root ? hostPath : path.resolve(hostPath)
  const initialParsed = path.parse(initial)
  let root = initialParsed.root
  let resolvedSegments: string[] = []
  let lastResolvedIsDir = true
  const splitTargetParts = (raw: string, sliceStart: number): string[] => {
    const parts = raw.slice(sliceStart).split(/\/+/).filter(Boolean)
    if (raw.endsWith('/') && parts.length > 0) {
      parts.push('.')
    }
    return parts
  }
  let pending = splitTargetParts(initial, root.length)
  const symlinkHops: string[] = []
  let expansions = 0
  let entrySegments: string[] | null = null
  const result = (
    finalPath: string,
    exists: boolean,
    stoppedAtEntryRoot = false
  ): SymlinkChainInfo => ({
    finalPath,
    exists,
    symlinkHops,
    expansions,
    entrySegments,
    stoppedAtEntryRoot
  })

  while (pending.length > 0) {
    const segment = pending.shift()!
    if (segment === '.' || segment === '..') {
      if (!lastResolvedIsDir) {
        return result(
          path.resolve(path.join(root, ...resolvedSegments), segment, ...pending),
          false
        )
      }
      if (segment === '..') {
        resolvedSegments.pop()
      }
      continue
    }
    const prefix = path.join(root, ...resolvedSegments, segment)
    if (entryRoot && entrySegments === null) {
      const candidateStep = path.join(await canonicalizeParent(prefix), segment)
      if (
        isPathInAnyMutableWorktree([entryRoot], candidateStep) &&
        !(await isAliasOfGitDir(entryRoot, candidateStep))
      ) {
        const relParts = path
          .relative(entryRoot.realTopLevel, candidateStep)
          .split(path.sep)
          .filter(Boolean)
        if (relParts.length > 0) {
          entrySegments = [...relParts, ...pending]
          if (stopAtEntryRoot) {
            return result(candidateStep, false, true)
          }
        }
      }
    }
    let info: Awaited<ReturnType<typeof lstat>>
    try {
      info = await lstat(prefix)
    } catch (error) {
      if (isAbsentFsError(error)) {
        return result(path.resolve(await canonicalizeParent(prefix), segment, ...pending), false)
      }
      throw error
    }
    if (info.isSymbolicLink()) {
      expansions++
      if (expansions > maxExpansions) {
        throw new Error(`Cannot restore checkpoint: too many symbolic links resolving ${hostPath}`)
      }
      symlinkHops.push(path.join(await canonicalizeParent(prefix), segment))
      const rawTarget = await readlink(prefix)
      const targetRoot = path.parse(rawTarget).root || null
      const targetParts = splitTargetParts(rawTarget, targetRoot ? targetRoot.length : 0)
      if (targetRoot !== null) {
        root = targetRoot
        resolvedSegments = []
        lastResolvedIsDir = true
      }
      pending = [...targetParts, ...pending]
      continue
    }
    resolvedSegments.push(segment)
    lastResolvedIsDir = info.isDirectory()
  }

  const current = path.join(root, ...resolvedSegments)
  const finalPath = await realpath(current).catch((error) => {
    if (isAbsentFsError(error)) {
      return current
    }
    throw error
  })
  return result(finalPath, true)
}

/** True iff the innermost enclosing boundary across all worktree roots and git dirs is a mutable worktree (not `.git` or a common dir). */
export function isPathInAnyMutableWorktree(
  roots: readonly WorktreeRootBounds[],
  candidateHostPath: string
): boolean {
  let bestLen = -1
  let bestIsWorktree = false
  for (const root of roots) {
    const boundaries: [string, boolean, boolean][] = [
      [root.realTopLevel, true, true],
      [path.join(root.realTopLevel, '.git'), false, false]
    ]
    if (root.realCommonDir) {
      boundaries.push([root.realCommonDir, false, false])
    }
    for (const [boundary, isWorktree, strict] of boundaries) {
      if (
        (strict && candidateHostPath === boundary) ||
        !isHostPathContainedIn(boundary, candidateHostPath)
      ) {
        continue
      }
      if (boundary.length > bestLen || (boundary.length === bestLen && !isWorktree)) {
        bestLen = boundary.length
        bestIsWorktree = isWorktree
      }
    }
  }
  return bestLen !== -1 && bestIsWorktree
}

/** Refuse restore before mutation if `.git/info/attributes` (or any symlink hop) resolves into a mutable worktree. */
export async function guardGitInfoAttributes(input: {
  topTarget: CheckpointGitTarget
  realTopLevel: string
  localCommonDir: string | null
  extraWorktreeRoots?: readonly WorktreeRootBounds[]
}): Promise<{ realCommonDir: string | null; policyFiles: string[] }> {
  const gitCommonDir =
    input.localCommonDir ?? (await resolveCheckpointGitCommonDir(input.topTarget))
  if (!gitCommonDir) {
    return { realCommonDir: null, policyFiles: [] }
  }
  const infoAttrsHost = path.join(gitCommonDir, 'info', 'attributes')
  const realCommonDir = await realpath(gitCommonDir).catch((error) => {
    if (isAbsentFsError(error)) {
      return path.resolve(gitCommonDir)
    }
    throw error
  })
  const chain = await inspectSymlinkChain(infoAttrsHost)
  const allRoots: WorktreeRootBounds[] = [
    { realTopLevel: input.realTopLevel, realCommonDir },
    ...(input.extraWorktreeRoots ?? [])
  ]
  for (const checked of [...chain.symlinkHops, chain.finalPath]) {
    if (isPathInAnyMutableWorktree(allRoots, checked)) {
      throw new Error(
        'Cannot restore checkpoint: .git/info/attributes points inside the workspace and could be modified by restore.'
      )
    }
  }
  const policyFiles = [...new Set([infoAttrsHost, ...chain.symlinkHops, chain.finalPath])]
  return { realCommonDir, policyFiles }
}
