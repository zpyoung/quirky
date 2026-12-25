// Which of a turn's files a card can say are reverted. The review names whole files and hunk ids,
// so a modified file counts only once something has read its patch.

import { useEffect, useMemo } from 'react'
import { create } from 'zustand'
import { useAppStore } from '@/store'
import type { TurnChangesFile } from '../../../../../shared/agent-session-journal-v1-items'
import { parseUnifiedPatchHunks } from '../../../../../shared/unified-patch-hunks'
import { isBinaryPatch, isWholeFileReverted } from '../turn-changes-tab/turn-changes-files'
import { useTurnChangesTabStore } from '../turn-changes-tab/turn-changes-tab-store'
import type { HunkPlace } from './cited-patch-lines'

type HunksByPath = ReadonlyMap<string, readonly HunkPlace[]>

// Why kept apart from the rows and the tab: both forget their patches when closed.
const useReadHunksStore = create<{ turns: Record<string, HunksByPath> }>()(() => ({ turns: {} }))

/** A turn's hunks come from fixed snapshots, so the first read of a file holds for good. */
function rememberHunks(turnKey: string, path: string, hunks: readonly HunkPlace[]): void {
  if (hunks.length === 0 || useReadHunksStore.getState().turns[turnKey]?.has(path)) {
    return
  }
  useReadHunksStore.setState(({ turns }) => ({
    turns: {
      ...turns,
      [turnKey]: new Map(turns[turnKey]).set(
        path,
        hunks.map(({ id, oldStart, oldCount, newStart, newCount }) => ({
          id,
          oldStart,
          oldCount,
          newStart,
          newCount
        }))
      )
    }
  }))
}

/** Records a patch read for a file, unless it cannot name every change. */
export function rememberTurnPatch(
  turnKey: string,
  path: string,
  patch: string,
  truncated: boolean
): void {
  if (!truncated && !isBinaryPatch(patch)) {
    rememberHunks(turnKey, path, parseUnifiedPatchHunks(path, patch))
  }
}

/** Where the changes of a turn's files are, for those whose patch something has read. */
export function useReadTurnHunks(turnKey: string): HunksByPath | undefined {
  return useReadHunksStore((state) => state.turns[turnKey])
}

/** The paths of a turn's files known to be reverted. Reads no patch of its own. */
export function useRevertedTurnFiles({
  turnKey,
  sessionId,
  turnId,
  files,
  reverted
}: {
  turnKey: string
  sessionId: string
  turnId: string
  files: readonly TurnChangesFile[]
  reverted: readonly string[]
}): ReadonlySet<string> {
  const tabId = useAppStore((state) =>
    reverted.length === 0
      ? undefined
      : state.openFiles.find(
          (file) => file.turnChanges?.turnId === turnId && file.turnChanges.sessionId === sessionId
        )?.id
  )
  const tabPatches = useTurnChangesTabStore((state) =>
    tabId === undefined ? undefined : state.views[tabId]?.patches
  )
  useEffect(() => {
    for (const [path, patch] of tabPatches ?? []) {
      if (patch.state === 'ready' && !patch.truncated && !patch.binary) {
        rememberHunks(turnKey, path, patch.hunks)
      }
    }
  }, [tabPatches, turnKey])
  const read = useReadTurnHunks(turnKey)
  return useMemo(() => {
    const ids = new Set(reverted)
    const allHunksReverted = (path: string): boolean =>
      read?.get(path)?.every(({ id }) => ids.has(id)) === true
    return new Set(
      files
        .filter(
          (file) =>
            isWholeFileReverted(file, ids) ||
            (file.status === 'modified' && allHunksReverted(file.path))
        )
        .map((file) => file.path)
    )
  }, [files, read, reverted])
}
