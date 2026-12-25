// Whether the saved edits of a file can be taken back as things stand now. Undo asks this before it
// writes, and what it gets back says whether the old contents may simply be put in place.

import { realpath } from 'node:fs/promises'
import type { UnsavedTextGateway } from '../../../shared/turn-changes-review'
import { sourceRootIdentity } from '../../plugins/plugin-source-capture'
import { sameContents, type FileContents } from './edit-explanation'
import type { EditVersionReason, EditVersions, SavedEdit } from './edit-versions'
import { EditedFileReads } from './edited-file-read'

export type EditReplay =
  | {
      state: 'ready'
      edits: SavedEdit[]
      current: FileContents
      /** False once anything else changed the file: then only a merge keeps what others wrote. */
      mayOverwrite: boolean
    }
  | {
      state: 'prevented'
      reason:
        | 'not-captured'
        | 'expired'
        | 'uncertain-writer'
        | 'workspace-changed'
        | 'unsaved-text'
        | 'unreadable'
      /** Why the change couldn't be proven, with `uncertain-writer`. */
      because?: EditVersionReason
    }

type ReplayRequest = {
  session: string
  turnId: string
  path: string
  /** The chat's workspace as this host finds it now. */
  workspace: { id: string; folder: string }
  /** What the open editors answered about this path. */
  unsaved: Pick<
    Awaited<ReturnType<UnsavedTextGateway['collect']>>,
    'texts' | 'silentPaths' | 'combinedDiffPaths'
  >
}

export async function replayableEdits(
  versions: EditVersions,
  { session, turnId, path, workspace, unsaved }: ReplayRequest,
  signal: AbortSignal
): Promise<EditReplay> {
  const root = await realpath(workspace.folder).catch(() => null)
  const identity = root && (await sourceRootIdentity(root).catch(() => null))
  const found = versions.ofTurn(session, turnId).filter((file) => file.path === path)
  const saved = found.find((file) => file.workspace.id === workspace.id)
  if (found.length === 0) {
    return { state: 'prevented', reason: 'not-captured' }
  }
  if (!root || !saved || found.length > 1 || saved.workspace.root !== identity) {
    return { state: 'prevented', reason: 'workspace-changed' }
  }
  if (saved.state === 'review-only') {
    return { state: 'prevented', reason: 'uncertain-writer', because: saved.reason }
  }
  if (saved.state === 'expired') {
    return { state: 'prevented', reason: 'expired' }
  }
  const isUnsaved =
    unsaved.texts.some((text) => text.path === path) ||
    unsaved.silentPaths.includes(path) ||
    unsaved.combinedDiffPaths.includes(path)
  if (isUnsaved) {
    return { state: 'prevented', reason: 'unsaved-text' }
  }
  const read = await new EditedFileReads().read(root, path, signal)
  if (read.kind !== 'file' && read.kind !== 'absent') {
    return { state: 'prevented', reason: 'unreadable' }
  }
  const { edits, othersBetween } = saved
  const current = read.kind === 'file' ? read.bytes : null
  const left = edits.at(-1)?.after ?? null
  return {
    state: 'ready',
    edits,
    current,
    mayOverwrite: !othersBetween && sameContents(current, left)
  }
}
