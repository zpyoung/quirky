import type { ResultCheckpoint } from '../../shared/fork-loops/loop-result-comparison'
import type { LoopCheckpointView } from '../../shared/fork-loops/loop-checkpoint'
import { errorMessage } from './loop-agent-session'
import type { LoopArtifactStore } from './loop-artifact-store'
import type { StoredCheckpoint } from './loop-checkpoint-store'
import { gitWorkspaceRoot, holdTree, isTreeHeld } from './loop-checkpoint-tree'
import type { StoredLoop } from './loop-database'
import type { LoopWorkspaceTarget } from './loop-notes-file'
import { manifestDigest, readOutputs } from './loop-output-files'
import { parseWorkspaceInput } from './loop-workspace-input'

export type SavedFiles = Pick<StoredCheckpoint, 'tree' | 'outputs' | 'unsavedReason'>

/** Saves the files `workspace` held when `input` was measured, for `loop` to go back to. */
export async function saveWorkspaceFiles(
  artifacts: Pick<LoopArtifactStore, 'save'>,
  loop: Pick<StoredLoop, 'id' | 'config'>,
  workspace: LoopWorkspaceTarget | null,
  input: string | null
): Promise<SavedFiles> {
  const reasons: string[] = []
  const measured = input === null ? null : parseWorkspaceInput(input)
  if (!workspace || !measured) {
    return { tree: null, outputs: null, unsavedReason: 'the workspace could not be read' }
  }
  const { workspacePath, kind } = workspace
  const roots = loop.config.checkpoints?.outputs ?? []
  let tree: StoredCheckpoint['tree'] = null
  if (kind === 'folder' && roots.length === 0) {
    reasons.push('a plain folder has no snapshots; name the outputs to keep')
  } else if (measured.tree !== null) {
    try {
      if (await gitWorkspaceRoot(workspacePath)) {
        tree = await holdTree(workspacePath, loop.id, measured.tree)
      } else {
        reasons.push('the workspace is a subfolder of its git repository')
      }
    } catch (error) {
      reasons.push(`its git snapshot could not be kept: ${errorMessage(error)}`)
    }
  }
  let outputs: StoredCheckpoint['outputs'] = null
  if (roots.length > 0) {
    const saved = await readOutputs(workspacePath, roots, (bytes) => artifacts.save(loop.id, bytes))
    // evidence describes the outputs that were measured, not whatever replaced them since
    if (manifestDigest(saved) === measured.outputs) {
      outputs = saved
      reasons.push(...saved.skipped.map(({ path, reason }) => `${path}: ${reason}`))
    } else {
      reasons.push('an output changed after it was measured')
    }
  }
  return { tree, outputs, unsavedReason: reasons.length > 0 ? reasons.join('; ') : null }
}

/** What is left on disk of a checkpoint's files. The same answer twice: for a comparison, and in words. */
export async function savedFilesOf(
  artifacts: Pick<LoopArtifactStore, 'has'>,
  loop: Pick<StoredLoop, 'id' | 'workspaceKind'>,
  row: StoredCheckpoint
): Promise<{ files: ResultCheckpoint['files']; recovery: LoopCheckpointView['recovery'] }> {
  if (row.releasedAt !== null) {
    return {
      files: 'released',
      recovery: { state: 'none', reasons: ['its files are no longer kept'] }
    }
  }
  const reasons = row.unsavedReason === null ? [] : [row.unsavedReason]
  const held = row.tree !== null && (await isTreeHeld(row.tree))
  if (row.tree && !held) {
    reasons.push('its git snapshot is gone')
  }
  let saved = 0
  for (const { path, sha256 } of row.outputs?.files ?? []) {
    if (await artifacts.has(loop.id, sha256)) {
      saved += 1
    } else {
      reasons.push(`the saved copy of ${path} is missing`)
    }
  }
  const isMissing = (row.tree !== null && !held) || saved < (row.outputs?.files.length ?? 0)
  if (loop.workspaceKind === 'folder' && row.outputs) {
    reasons.push('only the named outputs are kept; other files in this folder are not')
  }
  const state = !held && saved === 0 ? 'none' : reasons.length > 0 ? 'partial' : 'full'
  const isIncomplete = row.unsavedReason !== null || state === 'none'
  return {
    files: isMissing ? 'missing' : isIncomplete ? 'incomplete' : 'kept',
    recovery: { state, reasons }
  }
}
