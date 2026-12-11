import {
  canQueueWorkspaceCleanupCandidate,
  type WorkspaceCleanupCandidate
} from '../../../../shared/workspace-cleanup'

/** The workspaces the footer offers to review: archived or idle, with nothing blocking their removal. */
export function countDeletableCleanupCandidates(
  candidates: readonly WorkspaceCleanupCandidate[] | undefined
): number {
  return (candidates ?? []).filter(
    (candidate) =>
      candidate.reasons.length > 0 &&
      candidate.blockers.length === 0 &&
      canQueueWorkspaceCleanupCandidate(candidate)
  ).length
}
