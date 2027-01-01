import type { RestoreFile } from '../../shared/fork-loops/loop-checkpoint'
import { protectedPathHits } from '../../shared/fork-loops/loop-progress'
import type { TreeSnapshot } from '../../shared/fork-loops/loop-types'
import { isIgnoredInWorktree } from '../native-chat/checkpoints/git-checkpoint-commit-attributes-io'
import {
  readRevertFile,
  type DiskChange,
  type DiskFile
} from '../native-chat/turn-review/revert/revert-disk-file'
import {
  locateRevertFile,
  type RevertLocation
} from '../native-chat/turn-review/revert/revert-path-guard'
import { sha256Of, type LoopArtifactStore } from './loop-artifact-store'
import { classifyChanges, type TreeDiff } from './loop-change-ownership'
import type { StoredCheckpoint, WorkspaceState, WorkspaceStep } from './loop-checkpoint-store'
import { isTreeHeld, readTreeFile, type TreeFile } from './loop-checkpoint-tree'
import type { LoopEvidenceTools } from './loop-driver-types'
import { isLoopFile } from './loop-iteration-evidence'
import type { LoopWorkspaceTarget } from './loop-notes-file'
import { readOutputs, unrecordedReason, type OutputManifest } from './loop-output-files'
import { sharedLinksIn } from './loop-race-tree'

export type PlannedFile = RestoreFile & { disk: DiskChange | null }
export type RestorePlan = { files: PlannedFile[]; now: WorkspaceState; treeUsable: boolean }

const PROTECTED_REASON = 'it is a protected path'
const MODE_EXECUTABLE = 0o755
const MODE_REGULAR = 0o644

type RestoreTarget =
  | { kind: 'missing' }
  | { kind: 'file'; bytes: Buffer; mode: number; exactMode: boolean }
  | { kind: 'unavailable'; reason: string }

const unavailable = (reason: string): RestoreTarget => ({ kind: 'unavailable', reason })

/** What a file of a tree that `holder` keeps would be written back as. */
export function treeTargetOf(file: TreeFile, holder: 'checkpoint' | 'candidate'): RestoreTarget {
  if (file.kind === 'other') {
    return unavailable(`the ${holder} holds a link, a submodule or a file over 5 MB there`)
  }
  return file.kind === 'missing'
    ? file
    : {
        kind: 'file',
        bytes: file.bytes,
        mode: file.executable ? MODE_EXECUTABLE : MODE_REGULAR,
        exactMode: false
      }
}

/** The workspace as it is now, hashed the way checkpoints and steps are. */
export async function readWorkspaceState(
  workspace: LoopWorkspaceTarget,
  tools: Pick<LoopEvidenceTools, 'snapshotTree'>,
  outputs: readonly string[] | undefined
): Promise<WorkspaceState> {
  const tree: TreeSnapshot | null =
    workspace.kind === 'git' ? await tools.snapshotTree(workspace) : null
  return {
    tree: tree?.treeId ?? null,
    outputs: outputs?.length ? await readOutputs(workspace.workspacePath, outputs) : null
  }
}

export function treeDiffOf(
  workspace: LoopWorkspaceTarget,
  tools: Pick<LoopEvidenceTools, 'diffTrees'>
): TreeDiff {
  const known = new Map<string, Promise<string[] | null>>()
  return (before, after) => {
    const key = `${before} ${after}`
    const diff =
      known.get(key) ??
      (before === after
        ? Promise.resolve([])
        : tools
            .diffTrees(
              { treeId: before, headSha: null },
              { treeId: after, headSha: null },
              workspace
            )
            .then((stats) => stats?.files ?? null))
    known.set(key, diff)
    return diff
  }
}

function changedOutputs(from: OutputManifest | null, now: OutputManifest | null): string[] {
  const hashes = new Map((now?.files ?? []).map((file) => [file.path, file.sha256]))
  const changed = (from?.files ?? []).filter((file) => hashes.get(file.path) !== file.sha256)
  const kept = new Set((from?.files ?? []).map((file) => file.path))
  return [
    ...changed.map((file) => file.path),
    ...(now?.files ?? []).map((file) => file.path).filter((path) => !kept.has(path)),
    ...(now?.skipped ?? []).map((entry) => entry.path)
  ]
}

/** What taking one file back would do to what is on disk, or why it can't be. */
export function changeFor(
  file: RevertLocation,
  disk: DiskFile,
  target: RestoreTarget
): { change: DiskChange | null } | { blocked: string } {
  if (target.kind === 'unavailable') {
    return { blocked: target.reason }
  }
  if (disk.kind === 'other' || disk.kind === 'too-large') {
    return { blocked: disk.kind === 'other' ? 'it is not a regular file now' : 'it is over 5 MB' }
  }
  if (target.kind === 'missing') {
    return {
      change:
        disk.kind === 'missing'
          ? null
          : { kind: 'remove', file, before: disk.bytes, mode: disk.mode }
    }
  }
  if (disk.kind === 'missing') {
    const { bytes, mode, exactMode } = target
    return { change: { kind: 'create', file, after: bytes, mode, exactMode } }
  }
  if (((disk.mode & 0o111) !== 0) !== ((target.mode & 0o111) !== 0)) {
    return { blocked: 'its executable bit changed; set it by hand first' }
  }
  return {
    change: disk.bytes.equals(target.bytes)
      ? null
      : { kind: 'replace', file, before: disk.bytes, after: target.bytes }
  }
}

/**
 * Whether git may have ignored `path` when the checkpoint was taken. Its tree then lacks the file
 * without proving that the file was not there, so nobody can say the loop made it.
 */
async function mayPredateCheckpoint(
  root: string,
  path: string,
  changed: ReadonlySet<string>
): Promise<boolean> {
  const folders = path.split('/').slice(0, -1)
  const rules = ['', ...folders.map((_, depth) => `${folders.slice(0, depth + 1).join('/')}/`)]
  return (
    rules.some((folder) => changed.has(`${folder}.gitignore`)) ||
    // an ignored file is in a tree only once someone added it by force
    (await isIgnoredInWorktree({ cwd: root }, path).catch(() => true))
  )
}

/**
 * Works out, without writing anything, what going back to `checkpoint` would do to each file that
 * differs now, and whether the loop may decide that alone.
 */
export async function planRestore(args: {
  loopId: string
  checkpoint: StoredCheckpoint
  /** What the files were before the work in `checkpoint`, when that was done in another folder. */
  origin?: Pick<StoredCheckpoint, 'tree' | 'outputs'>
  steps: readonly WorkspaceStep[]
  workspace: LoopWorkspaceTarget
  protectedPaths: string[]
  tools: Pick<LoopEvidenceTools, 'snapshotTree' | 'diffTrees'>
  artifacts: Pick<LoopArtifactStore, 'read'>
}): Promise<RestorePlan> {
  const { checkpoint, origin, workspace, tools, artifacts } = args
  const root = workspace.workspacePath
  const now = await readWorkspaceState(workspace, tools, checkpoint.outputs?.roots)
  const diff = treeDiffOf(workspace, tools)
  const heldTreeOf = async (row: Pick<StoredCheckpoint, 'tree'>): Promise<string | null> =>
    row.tree && (await isTreeHeld(row.tree)) ? row.tree.id : null
  const tree = await heldTreeOf(checkpoint)
  const inTree = tree && now.tree ? await diff(now.tree, tree) : null
  const treePaths = new Set(inTree)
  const outputPaths = changedOutputs(checkpoint.outputs, now.outputs)
  // the other folder had copies of what Quirky links to here
  const links = new Set(origin && now.tree ? await sharedLinksIn(root, now.tree) : [])
  const paths = [...new Set([...treePaths, ...outputPaths])].filter(
    (path) => !isLoopFile(path) && !links.has(path)
  )
  const owners = await classifyChanges({
    from: origin
      ? { tree: await heldTreeOf(origin), outputs: origin.outputs }
      : { tree, outputs: checkpoint.outputs },
    steps: args.steps,
    now,
    paths,
    diff
  })
  const isProtected = new Set(protectedPathHits(paths, args.protectedPaths))

  const targetOf = async (path: string): Promise<RestoreTarget> => {
    if (tree && treePaths.has(path)) {
      return treeTargetOf(await readTreeFile(root, tree, path), 'checkpoint')
    }
    const saved = checkpoint.outputs?.files.find((file) => file.path === path)
    if (!saved) {
      const reason = checkpoint.outputs && unrecordedReason(checkpoint.outputs, path)
      return reason ? unavailable(`it was not saved: ${reason}`) : { kind: 'missing' }
    }
    const bytes = await artifacts.read(args.loopId, saved.sha256)
    return bytes
      ? { kind: 'file', bytes, mode: saved.mode, exactMode: true }
      : unavailable('its saved copy is missing or damaged')
  }

  /** Whether the bytes on disk are the ones ownership was worked out for. */
  const isAsClassified = async (path: string, disk: DiskFile): Promise<boolean> => {
    if (now.tree && treePaths.has(path)) {
      const seen = await readTreeFile(root, now.tree, path)
      return seen.kind === 'file' && disk.kind === 'file'
        ? seen.bytes.equals(disk.bytes)
        : seen.kind === 'other' || seen.kind === disk.kind
    }
    const seen = now.outputs?.files.find((file) => file.path === path)
    return disk.kind === 'file' ? seen?.sha256 === sha256Of(disk.bytes) : seen === undefined
  }

  const files: PlannedFile[] = []
  for (const path of paths.sort()) {
    let { owner, reason } = owners.get(path) ?? { owner: 'unknown', reason: null }
    const location = await locateRevertFile(root, path)
    const disk = location ? await readRevertFile(location) : null
    const made =
      location && disk
        ? changeFor(location, disk, await targetOf(path))
        : { blocked: 'it is reached through a link' }
    const moved = disk !== null && !(await isAsClassified(path, disk))
    const change = 'change' in made ? made.change : null
    if ('change' in made && change === null && !moved) {
      continue
    }
    if (
      owner === 'loop' &&
      // the other folder started with this very file in git, so its absence there is a removal
      !origin &&
      change?.kind === 'remove' &&
      treePaths.has(path) &&
      (await mayPredateCheckpoint(root, path, treePaths))
    ) {
      owner = 'unknown'
      reason = 'git may have ignored it at the checkpoint, so it can be older than that'
    }
    const shown = { path, change: change?.kind ?? null }
    if (moved) {
      const why = 'it changed while it was being read'
      files.push({ ...shown, owner: 'unknown', state: 'blocked', reason: why, disk: null })
    } else if (owner === 'other') {
      const barred = isProtected.has(path)
        ? PROTECTED_REASON
        : 'blocked' in made
          ? made.blocked
          : null
      files.push(
        barred === null
          ? { ...shown, owner, state: 'kept', reason, disk: change }
          : { path, change: null, owner, state: 'kept', reason: barred, disk: null }
      )
    } else if (isProtected.has(path)) {
      files.push({ ...shown, owner, state: 'blocked', reason: PROTECTED_REASON, disk: null })
    } else if ('blocked' in made) {
      files.push({ ...shown, owner, state: 'blocked', reason: made.blocked, disk: null })
    } else {
      const state = owner === 'loop' ? 'ready' : 'needs-consent'
      files.push({ ...shown, owner, state, reason, disk: change })
    }
  }
  return { files, now, treeUsable: tree !== null && now.tree !== null && inTree !== null }
}

/** Identifies a plan: it changes with any listed file, its owner, or what would be written. */
export function planToken(reference: unknown, plan: RestorePlan): string {
  const files = plan.files.map(({ path, owner, state, disk }) => [
    path,
    owner,
    state,
    disk?.kind ?? null,
    disk && disk.kind !== 'create' ? sha256Of(disk.before) : null,
    disk && disk.kind !== 'remove' ? sha256Of(disk.after) : null
  ])
  return sha256Of(JSON.stringify([reference, files])).slice(0, 32)
}
