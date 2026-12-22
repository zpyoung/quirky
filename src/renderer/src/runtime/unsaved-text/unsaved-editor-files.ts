import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor'
import { getRuntimeTargetForFileOwner } from '@/lib/file-owner-runtime-target'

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

/** The tabs with unsaved edits, grouped by the host that owns their files. */
export function unsavedFilesByHost(state: AppState): Map<string, OpenFile[]> {
  const byHost = new Map<string, OpenFile[]>()
  for (const file of state.openFiles) {
    // An empty id names no workspace, and the host would reject the whole list for it.
    if (!holdsUnsavedText(state, file) || !file.worktreeId) {
      continue
    }
    const target = getRuntimeTargetForFileOwner(state, file.worktreeId, file.runtimeEnvironmentId)
    const host =
      target?.kind === 'environment'
        ? target.environmentId
        : target?.kind === 'local'
          ? LOCAL_UNSAVED_HOST
          : null
    if (host !== null) {
      byHost.set(host, [...(byHost.get(host) ?? []), file])
    }
  }
  return byHost
}
