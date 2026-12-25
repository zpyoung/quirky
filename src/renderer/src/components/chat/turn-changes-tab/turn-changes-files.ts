import type { TurnChangesFile } from '../../../../../shared/agent-session-journal-v1-items'
import {
  TURN_REVERT_MAX_HUNK_IDS,
  TURN_REVERT_MAX_TARGETS,
  type TurnRevertTarget
} from '../../../../../shared/turn-changes-review'
import type { UnifiedPatchHunk } from '../../../../../shared/unified-patch-hunks'

export type TurnFilePatch =
  | { state: 'loading' }
  | { state: 'ready'; hunks: UnifiedPatchHunk[]; truncated: boolean; binary: boolean }
  | { state: 'unavailable'; reason: 'gone' | 'not-git' | 'failed' }

/** Chosen hunk ids by file path. */
export type TurnHunkSelection = ReadonlyMap<string, readonly string[]>

export function isBinaryPatch(patch: string): boolean {
  return /^(Binary files .* differ|GIT binary patch)$/m.test(patch)
}

/** A created, deleted or renamed file is taken back whole, never change by change. */
export function wholeFileTarget(file: TurnChangesFile): TurnRevertTarget | null {
  if (file.status === 'modified') {
    return null
  }
  return { kind: file.status === 'added' ? 'delete-created' : 'restore-path', path: file.path }
}

/** Undo records only the path of a file that has none of its changes left. */
export function isHunkReverted(
  path: string,
  hunkId: string,
  reverted: ReadonlySet<string>
): boolean {
  return reverted.has(path) || reverted.has(hunkId)
}

export function revertibleHunkIds(
  path: string,
  patch: TurnFilePatch | undefined,
  reverted: ReadonlySet<string>
): string[] {
  return patch?.state === 'ready' && !patch.binary
    ? patch.hunks
        .filter((hunk) => hunk.complete && !isHunkReverted(path, hunk.id, reverted))
        .map((hunk) => hunk.id)
    : []
}

/** The picked changes as revert targets, without any reverted since they were picked. */
export function selectionTargets(
  selection: TurnHunkSelection,
  reverted: ReadonlySet<string>
): TurnRevertTarget[] {
  return [...selection].flatMap(([path, ids]) => {
    const hunkIds = ids.filter((id) => !isHunkReverted(path, id, reverted))
    return hunkIds.length > 0 ? [{ kind: 'hunks', path, hunkIds }] : []
  })
}

/** Whether one request can name all of `targets`. */
export function targetsFitOneRevert(targets: readonly TurnRevertTarget[]): boolean {
  return (
    targets.length <= TURN_REVERT_MAX_TARGETS &&
    targets.every(
      (target) => target.kind !== 'hunks' || target.hunkIds.length <= TURN_REVERT_MAX_HUNK_IDS
    )
  )
}

export type SelectAllState = {
  /** Null until every modified file's patch has been read. */
  total: number | null
  allSelected: boolean
  hasModified: boolean
}

export function selectAllState(
  files: readonly TurnChangesFile[],
  patches: ReadonlyMap<string, TurnFilePatch>,
  selection: TurnHunkSelection,
  reverted: ReadonlySet<string>
): SelectAllState {
  const modified = files.filter((file) => file.status === 'modified')
  const ids = modified.flatMap((file) =>
    revertibleHunkIds(file.path, patches.get(file.path), reverted)
  )
  const read = modified.every((file) => patches.get(file.path)?.state === 'ready')
  const selected = new Set([...selection.values()].flat())
  return {
    total: read ? ids.length : null,
    allSelected: read && ids.length > 0 && ids.every((id) => selected.has(id)),
    hasModified: modified.length > 0 && (!read || ids.length > 0)
  }
}

/** How many of the turn's changes are reverted; null until the patches that say so are read.
 *  `everything` is false while any file holds a change that can't be counted. */
export function revertedProgress(
  files: readonly TurnChangesFile[],
  patches: ReadonlyMap<string, TurnFilePatch>,
  reverted: ReadonlySet<string>
): { reverted: number; total: number; everything: boolean } | null {
  let done = 0
  let total = 0
  let uncountable = false
  for (const file of files) {
    if (file.status !== 'modified') {
      total += 1
      done += isWholeFileReverted(file, reverted) ? 1 : 0
      continue
    }
    const patch = patches.get(file.path)
    if (patch?.state !== 'ready') {
      return null
    }
    uncountable ||= patch.binary || patch.truncated || patch.hunks.length === 0
    total += patch.hunks.length
    done += patch.hunks.filter((hunk) => isHunkReverted(file.path, hunk.id, reverted)).length
  }
  return { reverted: done, total, everything: !uncountable && total > 0 && done === total }
}

export function isWholeFileReverted(file: TurnChangesFile, reverted: ReadonlySet<string>): boolean {
  return reverted.has(file.path) || (file.oldPath !== undefined && reverted.has(file.oldPath))
}
