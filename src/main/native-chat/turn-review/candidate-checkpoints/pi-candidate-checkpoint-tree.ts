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
import {
  buildCheckpointEnv,
  CHECKPOINT_IDENTITY_ENV,
  runCheckpointGit
} from '../../checkpoints/git-checkpoint-env'
import { deleteGitCheckpointRefs } from '../../checkpoints/git-checkpoint-restore'
import { readTreeVersion } from '../revert/turn-tree-version'

const CANDIDATE_REFS_PREFIX = 'refs/quirky/pi-candidate-checkpoints'
const GIT_TIMEOUT_MS = 30_000
const MAX_DIFF_BYTES = 8 * 1024 * 1024

function refPrefixOf(sessionId: string): string {
  const scope = createHash('sha256').update(sessionId).digest('hex').slice(0, 24)
  return `${CANDIDATE_REFS_PREFIX}/${scope}/`
}

const git = (cwd: string, args: string[], env: NodeJS.ProcessEnv = {}, maxBuffer?: number) =>
  runCheckpointGit({ cwd, timeoutMs: GIT_TIMEOUT_MS }, args, {
    env: buildCheckpointEnv(env),
    ...(maxBuffer ? { maxBuffer } : {})
  })

/**
 * Captures the whole working tree as a git tree object, through the same snapshot turn trees and
 * check inputs use. Null for plain folders, folders below the repository root (whose tree paths
 * would not be their own), and when git fails.
 */
export async function snapshotWorkspaceTree(folder: string): Promise<string | null> {
  const snapshot = await snapshotTurnTree(folder, { seedIndex: true })
  return 'tree' in snapshot ? snapshot.tree : null
}

export type HeldCandidateTree = { id: string; ref: string; gitCommonDir: string }

/** Keeps `tree` from being collected, through a ref for this chat that nothing else names. */
export async function holdCandidateTree(
  folder: string,
  sessionId: string,
  tree: string
): Promise<HeldCandidateTree> {
  const ref = `${refPrefixOf(sessionId)}${tree}`
  const commit = await git(folder, ['commit-tree', tree, '-m', 'quirky pi candidate checkpoint'], {
    ...CHECKPOINT_IDENTITY_ENV
  })
  await git(folder, ['update-ref', ref, commit.stdout.trim()])
  const common = await git(folder, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  return { id: tree, ref, gitCommonDir: common.stdout.trim() }
}

export async function isCandidateTreeHeld({
  id,
  ref,
  gitCommonDir
}: HeldCandidateTree): Promise<boolean> {
  try {
    const { stdout } = await git(gitCommonDir, [
      'rev-parse',
      '--verify',
      '--quiet',
      `${ref}^{tree}`
    ])
    return stdout.trim() === id
  } catch {
    return false
  }
}

/** Lets go of every tree held for `sessionId` except `kept`, whatever an earlier cleanup left. */
export async function releaseCandidateTrees(
  gitCommonDir: string,
  sessionId: string,
  kept: ReadonlySet<string>
): Promise<void> {
  const listed = await git(gitCommonDir, [
    'for-each-ref',
    '--format=%(refname)',
    refPrefixOf(sessionId)
  ])
  const unkept = listed.stdout.split('\n').filter((ref) => ref !== '' && !kept.has(ref))
  if (unkept.length > 0) {
    await deleteGitCheckpointRefs({ cwd: gitCommonDir, timeoutMs: GIT_TIMEOUT_MS }, unkept, {
      gitCommonDir,
      includeSubmodules: false
    })
  }
}

export type CandidateTreeFile =
  | { kind: 'missing' }
  | { kind: 'file'; bytes: Buffer; executable: boolean }
  /** A folder, a link, a submodule or a file over the size limit. */
  | { kind: 'other' }

/** What a checkout of `tree` would write at `path`. */
export async function readCandidateTreeFile(
  root: string,
  tree: string,
  path: string
): Promise<CandidateTreeFile> {
  const version = await readTreeVersion(root, tree, '', path)
  if (version) {
    return { kind: 'file', bytes: version.checkedOut, executable: version.executable }
  }
  const { stdout } = await git(root, ['ls-tree', '-z', '--full-tree', tree, '--', path], {
    GIT_LITERAL_PATHSPECS: '1'
  })
  return stdout === '' ? { kind: 'missing' } : { kind: 'other' }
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

/** The patch from `before` to `after` for `paths`, read from the trees alone. */
export async function patchBetweenCandidateTrees(
  root: string,
  before: string,
  after: string,
  paths: readonly string[]
): Promise<string> {
  if (paths.length === 0) {
    return ''
  }
  const { stdout } = await git(
    root,
    [
      'diff',
      '--no-color',
      '--no-ext-diff',
      '--no-textconv',
      '--no-renames',
      before,
      after,
      '--',
      ...paths
    ],
    { GIT_LITERAL_PATHSPECS: '1' },
    MAX_DIFF_BYTES
  )
  return stdout
}
