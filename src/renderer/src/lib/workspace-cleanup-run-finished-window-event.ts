/** Renderer-internal fan-out for host `workspaceCleanupRunFinished` events. */
import type { WorkspaceCleanupRunFinishedEvent } from '../../../shared/workspace-cleanup-run'

export const WORKSPACE_CLEANUP_RUN_FINISHED_EVENT = 'quirky:workspace-cleanup-run-finished'

export type WorkspaceCleanupRunFinishedWindowDetail = {
  /** Runtime environment that published the event; null means desktop local host. */
  environmentId: string | null
  run: WorkspaceCleanupRunFinishedEvent['run']
}

export function emitWorkspaceCleanupRunFinishedWindowEvent(
  detail: WorkspaceCleanupRunFinishedWindowDetail
): void {
  window.dispatchEvent(
    new CustomEvent<WorkspaceCleanupRunFinishedWindowDetail>(WORKSPACE_CLEANUP_RUN_FINISHED_EVENT, {
      detail
    })
  )
}

export function onWorkspaceCleanupRunFinished(
  listener: (detail: WorkspaceCleanupRunFinishedWindowDetail) => void
): () => void {
  const handle = (event: Event): void => {
    const detail = (event as CustomEvent<unknown>).detail
    if (detail && typeof detail === 'object' && 'run' in detail) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: guarded by event name and 'run' property check
      listener(detail as WorkspaceCleanupRunFinishedWindowDetail)
    }
  }
  window.addEventListener(WORKSPACE_CLEANUP_RUN_FINISHED_EVENT, handle)
  return () => window.removeEventListener(WORKSPACE_CLEANUP_RUN_FINISHED_EVENT, handle)
}
