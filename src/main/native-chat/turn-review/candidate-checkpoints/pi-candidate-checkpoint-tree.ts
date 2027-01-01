// Pinning a Pi workspace as a git tree, folder-based. The tree is the candidate's file digest over
// the whole workspace; a hidden ref keeps it from collection. A plain folder, or a folder below
// its repository root, has no tree to pin and its candidates stay view-only.

import { createHash } from 'node:crypto'
import { readFile, realpath } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  listTreeChanges,
  snapshotWorkspaceTree as snapshotTurnTree
} from '../../../git/turn-tree-snapshot'
import type { HeldTree } from '../../../fork-loops/loop-checkpoint-store'
import { holdTreeUnder, releaseTreesUnder } from '../../../fork-loops/loop-checkpoint-tree'
import { buildCheckpointEnv, runCheckpointGit } from '../../checkpoints/git-checkpoint-env'

const CANDIDATE_REFS_PREFIX = 'refs/quirky/pi-candidate-checkpoints'
const GIT_TIMEOUT_MS = 30_000

function refPrefixOf(sessionId: string): string {
  const scope = createHash('sha256').update(sessionId).digest('hex').slice(0, 24)
  return `${CANDIDATE_REFS_PREFIX}/${scope}/`
}

const git = (cwd: string, args: string[]) =>
  runCheckpointGit({ cwd, timeoutMs: GIT_TIMEOUT_MS }, args, { env: buildCheckpointEnv({}) })

/**
 * Captures the whole working tree as a git tree object, through the same snapshot turn trees and
 * check inputs use. Null for plain folders, folders below the repository root (whose tree paths
 * would not be their own), and when git fails.
 */
export async function snapshotWorkspaceTree(folder: string): Promise<string | null> {
  const snapshot = await snapshotTurnTree(folder, { seedIndex: true })
  return 'tree' in snapshot ? snapshot.tree : null
}

/** Keeps `tree` from being collected, through a ref for this chat that nothing else names. */
export function holdCandidateTree(
  folder: string,
  sessionId: string,
  tree: string
): Promise<HeldTree> {
  return holdTreeUnder(folder, refPrefixOf(sessionId), tree, 'quirky pi candidate checkpoint')
}

/** Lets go of every tree held for `sessionId` except `kept`, whatever an earlier cleanup left. */
export function releaseCandidateTrees(
  gitCommonDir: string,
  sessionId: string,
  kept: ReadonlySet<string>
): Promise<void> {
  return releaseTreesUnder(gitCommonDir, refPrefixOf(sessionId), kept)
}

/** Paths that differ between two trees, renames named at both ends; null when git cannot say. */
export async function changedPathsBetweenTrees(
  root: string,
  before: string,
  after: string
): Promise<string[] | null> {
  if (before === after) {
    return []
  }
  try {
    const files = await listTreeChanges(root, before, after)
    return files.flatMap(({ path, oldPath }) => (oldPath === undefined ? [path] : [path, oldPath]))
  } catch {
    return null
  }
}

/**
 * Checks out one held candidate at `destination`, outside the workspace, through a detached
 * worktree on the ref that keeps its tree. The workspace is only read. Repository hooks stay off:
 * an export is a copy to look at, never a reason to run the repository's own code.
 */
export async function materializeCandidateExport(
  folder: string,
  ref: string,
  destination: string
): Promise<void> {
  await git(folder, [
    '-c',
    'core.hooksPath=/dev/null',
    'worktree',
    'add',
    '--detach',
    destination,
    ref
  ])
}

/** Removes one exported worktree and prunes its registration, leaving the repository as it was. */
export async function removeCandidateExport(
  gitCommonDir: string,
  destination: string
): Promise<void> {
  await git(gitCommonDir, ['worktree', 'remove', '--', destination])
}

/** The paths git currently registers as worktrees of this repository. */
export async function registeredWorktreePaths(gitCommonDir: string): Promise<string[] | null> {
  try {
    const { stdout } = await git(gitCommonDir, ['worktree', 'list', '--porcelain'])
    return stdout
      .split('\n')
      .filter((line) => line.startsWith('worktree '))
      .map((line) => line.slice('worktree '.length))
  } catch {
    return null
  }
}

export type CandidateExportIdentity = 'intact' | 'missing' | 'replaced'

/** The commit `ref` names right now, or null when git cannot resolve it. Resolved once at
 *  export creation so cleanup proof survives the ref expiring or being re-created. */
export async function heldCommitOf(folder: string, ref: string): Promise<string | null> {
  try {
    const { stdout } = await git(folder, ['rev-parse', '--verify', `${ref}^{commit}`])
    return stdout.trim() || null
  } catch {
    return null
  }
}

/** The tree `commit` holds, or null when git cannot resolve it. */
export async function treeOfCommit(folder: string, commit: string): Promise<string | null> {
  try {
    const { stdout } = await git(folder, ['rev-parse', '--verify', `${commit}^{tree}`])
    return stdout.trim() || null
  } catch {
    return null
  }
}

/**
 * Whether the folder at `destination` is still the worktree this export made, proven against
 * the commit recorded at creation, never the ref re-resolved now: its `.git` file points at a
 * registration exactly one level under the recorded common dir's `worktrees` folder, that
 * registration points back at the canonical destination, and HEAD is that recorded commit.
 * `missing` means the destination itself is gone; a destination that is present but unreadable
 * or foreign is `replaced`, and must never be deleted. All paths compare canonicalized, so a
 * `/var` recorded path and a `/private/var` registration still name the same folder.
 */
export async function candidateExportIdentity(args: {
  destination: string
  gitCommonDir: string
  expectedCommit: string
}): Promise<CandidateExportIdentity> {
  const { destination, gitCommonDir, expectedCommit } = args
  const canonicalDestination = await realpath(destination).catch(() => null)
  if (!canonicalDestination) {
    return 'missing'
  }
  // The recorded destination is canonical (creation stores it so); any redirect — a symlink
  // to another worktree at the same commit included — is a different folder than the copy.
  if (canonicalDestination !== destination) {
    return 'replaced'
  }
  let dotGit: string
  try {
    dotGit = await readFile(join(canonicalDestination, '.git'), 'utf8')
  } catch {
    return 'replaced'
  }
  const match = /^gitdir:\s*(.+?)\s*$/m.exec(dotGit)
  const registration = match?.[1]
  if (!registration) {
    return 'replaced'
  }
  const canonicalRegistration = await realpath(registration).catch(() => null)
  const worktreesRoot = await realpath(join(gitCommonDir, 'worktrees')).catch(() => null)
  if (
    !canonicalRegistration ||
    !worktreesRoot ||
    dirname(canonicalRegistration) !== worktreesRoot
  ) {
    return 'replaced'
  }
  try {
    const back = await readFile(join(canonicalRegistration, 'gitdir'), 'utf8')
    const head = await git(canonicalDestination, ['rev-parse', 'HEAD'])
    if (
      back.trim() !== join(canonicalDestination, '.git') ||
      head.stdout.trim() !== expectedCommit
    ) {
      return 'replaced'
    }
  } catch {
    return 'replaced'
  }
  return 'intact'
}

/** Whether the export holds work beyond its candidate; null when git cannot say. */
export async function candidateExportDirty(destination: string): Promise<boolean | null> {
  try {
    const { stdout } = await git(destination, ['status', '--porcelain', '--ignored'])
    return stdout.trim() !== ''
  } catch {
    return null
  }
}
