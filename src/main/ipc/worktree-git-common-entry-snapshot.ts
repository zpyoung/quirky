import { stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  BACKGROUND_WORKTREE_FS_PRIORITY,
  withBackgroundWorktreeFsSlot
} from '../lib/worktree-background-fs-semaphore'

const STRUCTURAL_METADATA_FILES = ['HEAD', 'gitdir', 'locked', 'config.worktree']
const INDEX_FILE = 'index'
const HEAD_LOG_FILE = join('logs', 'HEAD')
const GITDIR_FILE = 'gitdir'

function statSignature(value: { mtimeMs: number; ctimeMs: number; ino: number }): string {
  return `${value.mtimeMs}:${value.ctimeMs}:${value.ino}`
}

export async function gitCommonDirectorySignature(path: string): Promise<string> {
  try {
    const value = await stat(path)
    return `${statSignature(value)}:${value.size}`
  } catch {
    return 'missing'
  }
}

export async function gitCommonFileSignature(path: string): Promise<string | null> {
  try {
    const value = await stat(path)
    return value.isFile() ? `${statSignature(value)}:${value.size}` : null
  } catch {
    return null
  }
}

export type GitCommonEntrySnapshot = {
  dirSignature: string
  structuralSignatures: Map<string, string>
  indexSignature: string | null
  headLogSignature: string | null
}

// Why: git rewrites `gitdir` in place and appends `logs/HEAD` in place, so neither
// moves the entry dir's signature; stat them directly when the caller can't rely
// on a short backstop to catch them. Probed sequentially, returning the fresh signatures so a
// rescan does not stat the same leaves twice.
async function probeInPlaceLeaves(
  entryPath: string,
  previous: GitCommonEntrySnapshot
): Promise<{
  changed: boolean
  gitdirSignature: string | null
  headLogSignature?: string | null
}> {
  const gitdirSignature = await gitCommonFileSignature(join(entryPath, GITDIR_FILE))
  if (gitdirSignature !== (previous.structuralSignatures.get(GITDIR_FILE) ?? null)) {
    return { changed: true, gitdirSignature }
  }
  const headLogSignature = await gitCommonFileSignature(join(entryPath, HEAD_LOG_FILE))
  return {
    changed: headLogSignature !== previous.headLogSignature,
    gitdirSignature,
    headLogSignature
  }
}

// Only leaf rewrites count: a null side may be a transient stat miss, and
// create/unlink of a leaf (e.g. `locked`) is a real dir change anyway.
function gatedLeafRewritten(
  previous: GitCommonEntrySnapshot,
  next: GitCommonEntrySnapshot
): boolean {
  if (
    previous.indexSignature !== null &&
    next.indexSignature !== null &&
    previous.indexSignature !== next.indexSignature
  ) {
    return true
  }
  for (const [name, signature] of next.structuralSignatures) {
    const previousSignature = previous.structuralSignatures.get(name)
    if (
      name !== GITDIR_FILE &&
      previousSignature !== undefined &&
      previousSignature !== signature
    ) {
      return true
    }
  }
  return false
}

export function snapshotGitCommonEntry(
  entryPath: string,
  previous: GitCommonEntrySnapshot | undefined,
  forceFullScan: boolean,
  statInPlaceLeaves = false,
  onDirGateMiss?: () => void
): Promise<GitCommonEntrySnapshot> {
  return withBackgroundWorktreeFsSlot(
    () =>
      snapshotGitCommonEntryInSlot(
        entryPath,
        previous,
        forceFullScan,
        statInPlaceLeaves,
        onDirGateMiss
      ),
    // entryPath is `<commonDir>/worktrees/<entryName>`; scope to `<commonDir>` like every other probe.
    {
      priority: BACKGROUND_WORKTREE_FS_PRIORITY.background,
      scopeKey: dirname(dirname(entryPath))
    }
  )
}

async function snapshotGitCommonEntryInSlot(
  entryPath: string,
  previous: GitCommonEntrySnapshot | undefined,
  forceFullScan: boolean,
  statInPlaceLeaves = false,
  onDirGateMiss?: () => void
): Promise<GitCommonEntrySnapshot> {
  // Git writes HEAD/index/config.worktree/locked via a lock file + rename inside the
  // entry dir, so the entry dir's own signature moves on every one of those writes
  // (verified against git 2.55: checkout, commit, amend, reset, ref updates, stash,
  // worktree lock/unlock, config --worktree, index writes all move it). The one
  // in-place exception is `gitdir` (worktree move/repair), which the periodic
  // forceFullScan backstop (INDEX_BACKSTOP_TICKS) below re-stats regardless of this
  // gate. Gating all of these leaves on the entry-dir signature turns an unchanged
  // entry into a single stat per tick instead of stat-ing every leaf every tick.
  // statInPlaceLeaves adds the two in-place leaves for slow-cadence callers.
  // Stats run sequentially inside the caller's semaphore slot, so each slot uses at most one libuv thread.
  const nextDirSignature = await gitCommonDirectorySignature(entryPath)
  if (nextDirSignature === 'missing') {
    return (
      previous ?? {
        dirSignature: nextDirSignature,
        structuralSignatures: new Map(),
        indexSignature: null,
        headLogSignature: null
      }
    )
  }
  const dirChanged = !previous || forceFullScan || previous.dirSignature !== nextDirSignature
  let probedGitdir: string | null | undefined
  let probedHeadLog: string | null | undefined
  if (!dirChanged) {
    if (!statInPlaceLeaves) {
      return previous
    }
    const probe = await probeInPlaceLeaves(entryPath, previous)
    if (!probe.changed) {
      return previous
    }
    probedGitdir = probe.gitdirSignature
    probedHeadLog = probe.headLogSignature
  }
  const structuralSignatures = new Map<string, string>()
  const headLogSignature =
    probedHeadLog !== undefined
      ? probedHeadLog
      : await gitCommonFileSignature(join(entryPath, HEAD_LOG_FILE))
  const indexSignature = await gitCommonFileSignature(join(entryPath, INDEX_FILE))
  for (const name of STRUCTURAL_METADATA_FILES) {
    const signature =
      name === GITDIR_FILE && probedGitdir !== undefined
        ? probedGitdir
        : await gitCommonFileSignature(join(entryPath, name))
    if (signature !== null) {
      structuralSignatures.set(name, signature)
    }
  }
  const next = {
    dirSignature: nextDirSignature,
    structuralSignatures,
    indexSignature,
    headLogSignature
  }
  // Why: re-stat the dir so a rename landing between the dir and leaf stats isn't
  // mistaken for a filesystem whose dir signature ignores child renames.
  if (
    onDirGateMiss &&
    previous &&
    previous.dirSignature === nextDirSignature &&
    gatedLeafRewritten(previous, next) &&
    (await gitCommonDirectorySignature(entryPath)) === nextDirSignature
  ) {
    onDirGateMiss()
  }
  return next
}
