import type { WorkspaceCleanupCandidate } from '../../../../shared/workspace-cleanup'
import { normalizeRuntimePathForComparison } from '../../../../shared/cross-platform-path'
import type { WorkspaceCleanupFailure } from '@/store/slices/workspace-cleanup-removal'
import { translate } from '@/i18n/i18n'
import { StrictDescendantPathIndex, strictAncestorPaths } from '@/lib/strict-descendant-path-index'
import {
  getWorkspaceCleanupCandidateHostId,
  getWorkspaceCleanupCandidateIdentity,
  getWorkspaceCleanupHostIdentity
} from '../../../../shared/workspace-cleanup-host-identity'

// Why: an ancestor skip is provisional while every blocking descendant is still
// removing; it hardens or lifts once the blockers settle authoritatively.
export type SkippedWorkspaceCleanupAncestor = {
  candidate: WorkspaceCleanupCandidate
  failure: WorkspaceCleanupFailure
  provisional: boolean
}

export function getSkippedAncestorMessage(provisional: boolean): string {
  return provisional
    ? translate(
        'auto.components.workspace.cleanup.backgroundRemoval.skippedPendingAncestor',
        'Skipped because a nested workspace has not finished removing.'
      )
    : translate(
        'auto.components.workspace.cleanup.backgroundRemoval.skippedAncestor',
        'Skipped because a nested workspace could not be removed.'
      )
}

export function getWorkspaceCleanupCandidatePathKey(candidate: WorkspaceCleanupCandidate): string {
  return getWorkspaceCleanupHostIdentity(
    getWorkspaceCleanupCandidateHostId(candidate),
    normalizeRuntimePathForComparison(candidate.path)
  )
}

export function hasStrictWorkspaceCleanupAncestorIn(
  candidate: WorkspaceCleanupCandidate,
  ancestorPaths: ReadonlySet<string>
): boolean {
  const host = getWorkspaceCleanupCandidateHostId(candidate)
  for (const path of strictAncestorPaths(normalizeRuntimePathForComparison(candidate.path))) {
    if (ancestorPaths.has(getWorkspaceCleanupHostIdentity(host, path))) {
      return true
    }
  }
  return false
}

export class WorkspaceCleanupBlockerIndex {
  private readonly descendants = new StrictDescendantPathIndex<WorkspaceCleanupCandidate>(
    getWorkspaceCleanupHostIdentity
  )
  private readonly byIdentity = new Map<string, WorkspaceCleanupCandidate>()

  add(candidate: WorkspaceCleanupCandidate): void {
    if (this.descendants.add(candidate, getWorkspaceCleanupCandidateHostId(candidate))) {
      this.byIdentity.set(getWorkspaceCleanupCandidateIdentity(candidate), candidate)
    }
  }

  remove(candidate: WorkspaceCleanupCandidate): void {
    const identity = getWorkspaceCleanupCandidateIdentity(candidate)
    if (this.descendants.remove(candidate) && this.byIdentity.get(identity) === candidate) {
      this.byIdentity.delete(identity)
    }
  }

  findByIdentity(identity: string): WorkspaceCleanupCandidate | undefined {
    return this.byIdentity.get(identity)
  }

  findDescendants(
    candidate: WorkspaceCleanupCandidate
  ): ReadonlySet<WorkspaceCleanupCandidate> | undefined {
    return this.descendants.find(candidate.path, getWorkspaceCleanupCandidateHostId(candidate))
  }

  clear(): void {
    this.descendants.clear()
    this.byIdentity.clear()
  }
}

export function areWorkspaceCleanupBlockersProvisional(
  blockers: ReadonlySet<WorkspaceCleanupCandidate>,
  provisionallyBlocked: ReadonlySet<WorkspaceCleanupCandidate>
): boolean {
  for (const blocker of blockers) {
    if (!provisionallyBlocked.has(blocker)) {
      return false
    }
  }
  return true
}
