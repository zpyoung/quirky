import type { WorkstreamService } from './workstream-service'

type RemovalEventSource = {
  onWorktreeLifecycle?: (
    listener: (event: { kind: string; worktreeId: string; hostId?: string }) => void
  ) => () => void
}

/**
 * Keeps workstream membership honest when a member's worktree is removed by anything other than a
 * workstream close, so an orchestrator's own removal is detached and recorded.
 */
export function observeWorktreeRemovals(
  source: RemovalEventSource,
  service: Pick<WorkstreamService, 'noteWorktreeRemoved'>
): () => void {
  if (typeof source.onWorktreeLifecycle !== 'function') {
    return () => {}
  }
  return source.onWorktreeLifecycle((event) => {
    if (event.kind !== 'removed') {
      return
    }
    service.noteWorktreeRemoved(event.worktreeId, event.hostId).catch((error: unknown) => {
      console.warn('[workstreams] could not record a removed member', event.worktreeId, error)
    })
  })
}
