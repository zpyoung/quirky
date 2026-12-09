import { realpath } from 'node:fs/promises'
import path from 'node:path'
import {
  guardGitInfoAttributes,
  inspectSymlinkChain,
  isPathInAnyMutableWorktree,
  type WorktreeRootBounds
} from './git-checkpoint-attributes-guard'
import { copyBoundedCoreAttributes } from './git-checkpoint-core-attributes-snapshot'
import { runCheckpointGit, type CheckpointGitTarget } from './git-checkpoint-env'
export {
  prepareCheckpointCoreAttributesArgs,
  type CheckpointCoreAttributesResult
} from './git-checkpoint-commit-attributes'

function readNulValue(stdout: string): string {
  const nul = stdout.indexOf('\0')
  return nul === -1 ? stdout : stdout.slice(0, nul)
}

async function resolveCoreAttributesCandidate(input: {
  topTarget: CheckpointGitTarget
  topLevel: string
}): Promise<{ hostPath: string; isExplicit: boolean } | null> {
  const configResult = await runCheckpointGit(
    input.topTarget,
    ['config', '--null', '--type=path', '--get', 'core.attributesFile'],
    { allowNonZeroExit: true }
  )
  if (configResult.exitCode > 1) {
    throw new Error(
      configResult.stderr.trim() || 'Could not inspect core.attributesFile during restore.'
    )
  }
  if (configResult.exitCode === 0) {
    const raw = readNulValue(configResult.stdout)
    if (!raw) {
      return null
    }
    return {
      hostPath: path.isAbsolute(raw) ? raw : `${input.topLevel}${path.sep}${raw}`,
      isExplicit: true
    }
  }
  const xdg = process.env.XDG_CONFIG_HOME
  const home = process.env.HOME
  const xdgBase = xdg ? (path.isAbsolute(xdg) ? xdg : `${input.topLevel}${path.sep}${xdg}`) : null
  const hostPath = xdgBase
    ? `${xdgBase}${path.sep}git${path.sep}attributes`
    : home
      ? `${home}${path.sep}.config${path.sep}git${path.sep}attributes`
      : null
  return hostPath ? { hostPath, isExplicit: false } : null
}

export type LiveCoreAttributesSnapshot = {
  hasSnapshot: boolean
  entrySegments: string[] | null
  inExtraWorktree: boolean
  policyFiles: string[]
  worktreeRoot: WorktreeRootBounds
}

/** Guard `.git/info/attributes` symlinks and snapshot pre-restore `core.attributesFile` before any disk mutation. */
export async function snapshotLiveCoreAttributes(input: {
  topTarget: CheckpointGitTarget
  topLevel: string
  localCommonDir: string | null
  coreAttrsPath: string
  extraWorktreeRoots?: readonly WorktreeRootBounds[]
}): Promise<LiveCoreAttributesSnapshot> {
  const realTopLevel = await realpath(input.topLevel)
  const { realCommonDir, policyFiles } = await guardGitInfoAttributes({
    topTarget: input.topTarget,
    realTopLevel,
    localCommonDir: input.localCommonDir,
    extraWorktreeRoots: input.extraWorktreeRoots
  })
  const ownRoot: WorktreeRootBounds = { realTopLevel, realCommonDir }
  const empty: LiveCoreAttributesSnapshot = {
    hasSnapshot: false,
    entrySegments: null,
    inExtraWorktree: false,
    policyFiles,
    worktreeRoot: ownRoot
  }
  const candidate = await resolveCoreAttributesCandidate(input)
  if (!candidate) {
    return empty
  }
  const chain = await inspectSymlinkChain(candidate.hostPath, { entryRoot: ownRoot })
  const extraRoots = input.extraWorktreeRoots ?? []
  const allRoots: WorktreeRootBounds[] = [ownRoot, ...extraRoots]
  const checkedPaths = [...chain.symlinkHops, chain.finalPath]
  const anyHopInWorktree =
    chain.entrySegments !== null ||
    checkedPaths.some((p) => isPathInAnyMutableWorktree(allRoots, p))
  if (!candidate.isExplicit && !anyHopInWorktree) {
    return empty
  }
  const inExtraWorktree =
    extraRoots.length > 0 &&
    checkedPaths.some(
      (p) => isPathInAnyMutableWorktree(allRoots, p) && !isPathInAnyMutableWorktree([ownRoot], p)
    )
  const mergedPolicyFiles = [
    ...new Set([...policyFiles, candidate.hostPath, ...chain.symlinkHops, chain.finalPath])
  ]
  const hasSnapshot = await copyBoundedCoreAttributes(
    chain.exists ? chain.finalPath : candidate.hostPath,
    input.coreAttrsPath
  )
  return {
    hasSnapshot,
    entrySegments: chain.entrySegments,
    inExtraWorktree,
    policyFiles: mergedPolicyFiles,
    worktreeRoot: ownRoot
  }
}
