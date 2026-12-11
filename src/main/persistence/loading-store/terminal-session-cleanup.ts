import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../../shared/workspace-session-state-types'
import type { PersistedState } from '../../../shared/persisted-state-types'
import {
  collectTerminalScrollbackSnapshotRefs,
  deleteTerminalScrollbackSnapshotSync
} from '../../terminal-scrollback-snapshots'
import type { StoreRuntimeState } from './store-runtime-state'

// Why localOnlyScrollbackByTabId is deliberately NOT here despite TERMINAL_SCROLLBACK_SESSION_HOMES
// pairing it with terminalLayoutsByTabId: full normalization reaches the fail-closed strip in
// workspace-session-terminal-buffers.ts, which drops a leaf whose worktree main cannot attribute —
// the renderer already capped that field with attribution in hand, and re-stripping it here is the
// scrollback loss the local-only home exists to prevent. Add it only together with that strip.
const WORKSPACE_SESSION_PATCH_FULL_NORMALIZATION_KEYS = new Set<keyof WorkspaceSessionState>([
  'tabsByWorktree',
  'terminalLayoutsByTabId'
])

export function workspaceSessionPatchNeedsFullNormalization(patch: WorkspaceSessionPatch): boolean {
  return Object.keys(patch).some((key) =>
    WORKSPACE_SESSION_PATCH_FULL_NORMALIZATION_KEYS.has(key as keyof WorkspaceSessionState)
  )
}

export function queueRemovedTerminalScrollbackSnapshots(
  pending: Set<string>,
  prior: WorkspaceSessionState | undefined,
  next: WorkspaceSessionState
): void {
  if (!prior || prior.terminalLayoutsByTabId === next.terminalLayoutsByTabId) {
    return
  }
  const priorRefs = collectTerminalScrollbackSnapshotRefs(prior)
  if (priorRefs.size === 0) {
    return
  }
  for (const ref of collectTerminalScrollbackSnapshotRefs(next)) {
    priorRefs.delete(ref)
  }
  for (const ref of priorRefs) {
    pending.add(ref)
  }
}

type ScrollbackCleanupState = Pick<
  StoreRuntimeState,
  | 'pendingScrollbackDeletes'
  | 'retainedScrollbackRefsByMigrationId'
  | 'terminalScrollbackSnapshotStorage'
> & { state: Pick<PersistedState, 'workspaceSession' | 'workspaceSessionsByHostId'> }

export function captureUnreferencedTerminalScrollback(runtime: ScrollbackCleanupState): string[] {
  if (runtime.pendingScrollbackDeletes.size === 0) {
    return []
  }
  const live = liveTerminalScrollbackRefs(runtime)
  return [...runtime.pendingScrollbackDeletes].filter((ref) => !live.has(ref))
}

export function collectCommittedTerminalScrollbackGarbage(
  runtime: ScrollbackCleanupState,
  refs: readonly string[]
): void {
  const live = liveTerminalScrollbackRefs(runtime)
  for (const ref of refs) {
    if (!live.has(ref)) {
      deleteTerminalScrollbackSnapshotSync(ref, runtime.terminalScrollbackSnapshotStorage)
      runtime.pendingScrollbackDeletes.delete(ref)
    }
  }
}

function liveTerminalScrollbackRefs(runtime: ScrollbackCleanupState): Set<string> {
  const live = collectTerminalScrollbackSnapshotRefs(runtime.state.workspaceSession)
  for (const session of Object.values(runtime.state.workspaceSessionsByHostId ?? {})) {
    if (session) {
      for (const ref of collectTerminalScrollbackSnapshotRefs(session)) {
        live.add(ref)
      }
    }
  }
  for (const retained of runtime.retainedScrollbackRefsByMigrationId.values()) {
    for (const ref of retained) {
      live.add(ref)
    }
  }
  return live
}
