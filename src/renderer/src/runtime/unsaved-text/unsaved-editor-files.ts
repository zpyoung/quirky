import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor'
import { getRuntimeTargetForFileOwner } from '@/lib/file-owner-runtime-target'
import {
  listCombinedDiffDraftRoots,
  listCombinedDiffDrafts,
  type CombinedDiffDraft
} from '@/components/editor/combined-diff/remember-view/combined-diff-view-cache'

// This app's runtime; environment ids are UUIDs, so it can't collide with one.
export const LOCAL_UNSAVED_HOST = '\0local'

export function unsavedHostTarget(host: string): RuntimeClientTarget {
  return host === LOCAL_UNSAVED_HOST
    ? { kind: 'local' }
    : { kind: 'environment', environmentId: host }
}

export function holdsUnsavedText(state: AppState, file: OpenFile): boolean {
  return file.isDirty || state.editorDrafts[file.id] !== undefined
}

function groupByOwnerHost<T extends { worktreeId: string; runtimeEnvironmentId?: string | null }>(
  state: AppState,
  items: readonly T[]
): Map<string, T[]> {
  const byHost = new Map<string, T[]>()
  for (const item of items) {
    // An empty id names no workspace, and the host would reject the whole list for it.
    if (!item.worktreeId) {
      continue
    }
    const target = getRuntimeTargetForFileOwner(state, item.worktreeId, item.runtimeEnvironmentId)
    const host =
      target?.kind === 'environment'
        ? target.environmentId
        : target?.kind === 'local'
          ? LOCAL_UNSAVED_HOST
          : null
    if (host !== null) {
      byHost.set(host, [...(byHost.get(host) ?? []), item])
    }
  }
  return byHost
}

/** The tabs with unsaved edits, grouped by the host that owns their files. */
export function unsavedFilesByHost(state: AppState): Map<string, OpenFile[]> {
  return groupByOwnerHost(
    state,
    state.openFiles.filter((file) => holdsUnsavedText(state, file))
  )
}

/** Files edited but not saved inside a combined diff, open or in a background tab. */
export function unsavedCombinedDiffFilesByHost(state: AppState): Map<string, CombinedDiffDraft[]> {
  return groupByOwnerHost(state, listCombinedDiffDrafts())
}

/** The combined diffs with unsaved edits, with the folder each shows. */
export function unsavedCombinedDiffRootsByHost(state: AppState) {
  return groupByOwnerHost(state, listCombinedDiffDraftRoots())
}

/** The workspaces on each host where this window has any unsaved edit. */
export function unsavedWorktreeIdsByHost(state: AppState): Map<string, string[]> {
  const ids = new Map<string, Set<string>>()
  for (const byHost of [unsavedFilesByHost(state), unsavedCombinedDiffFilesByHost(state)]) {
    for (const [host, files] of byHost) {
      ids.set(host, new Set([...(ids.get(host) ?? []), ...files.map((file) => file.worktreeId)]))
    }
  }
  return new Map([...ids].map(([host, worktreeIds]) => [host, [...worktreeIds].sort()]))
}
