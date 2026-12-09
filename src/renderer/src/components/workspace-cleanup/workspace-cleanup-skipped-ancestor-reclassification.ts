import type { WorkspaceCleanupCandidate } from '../../../../shared/workspace-cleanup'
import type { WorkspaceCleanupFailure } from '@/store/slices/workspace-cleanup-removal'
import {
  areWorkspaceCleanupBlockersProvisional,
  getSkippedAncestorMessage,
  type SkippedWorkspaceCleanupAncestor,
  type WorkspaceCleanupBlockerIndex
} from './workspace-cleanup-ancestor-skips'

export type SkippedAncestorReclassification = {
  unblocked: WorkspaceCleanupCandidate[]
  updatedFailures: WorkspaceCleanupFailure[]
}

// Late child settlement must recompute current blockers so provisional ancestor skips harden or lift.
export function reclassifySkippedWorkspaceCleanupAncestors({
  skippedAncestors,
  blockerIndex,
  provisionallyBlocked,
  failures
}: {
  skippedAncestors: SkippedWorkspaceCleanupAncestor[]
  blockerIndex: WorkspaceCleanupBlockerIndex
  provisionallyBlocked: Set<WorkspaceCleanupCandidate>
  failures: WorkspaceCleanupFailure[]
}): SkippedAncestorReclassification {
  const unblocked: WorkspaceCleanupCandidate[] = []
  const updatedFailures: WorkspaceCleanupFailure[] = []
  let changed = true
  while (changed) {
    changed = false
    let index = 0
    while (index < skippedAncestors.length) {
      const entry = skippedAncestors[index]
      const blockers = blockerIndex.findDescendants(entry.candidate)
      if (!blockers?.size) {
        skippedAncestors.splice(index, 1)
        blockerIndex.remove(entry.candidate)
        removeArrayEntry(failures, entry.failure)
        provisionallyBlocked.delete(entry.candidate)
        unblocked.push(entry.candidate)
        changed = true
        continue
      }
      const provisional = areWorkspaceCleanupBlockersProvisional(blockers, provisionallyBlocked)
      if (provisional !== entry.provisional) {
        entry.provisional = provisional
        entry.failure.message = getSkippedAncestorMessage(provisional)
        if (provisional) {
          entry.failure.provisional = true
        } else {
          delete entry.failure.provisional
        }
        if (provisional) {
          provisionallyBlocked.add(entry.candidate)
        } else {
          provisionallyBlocked.delete(entry.candidate)
        }
        updatedFailures.push(entry.failure)
        changed = true
      }
      index += 1
    }
  }
  return { unblocked, updatedFailures }
}

function removeArrayEntry<T>(entries: T[], entry: T): void {
  const index = entries.indexOf(entry)
  if (index !== -1) {
    entries.splice(index, 1)
  }
}
