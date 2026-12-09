import { toast } from 'sonner'
import type { WorkspaceCleanupCandidate } from '../../../../shared/workspace-cleanup'
import type {
  WorkspaceCleanupFailure,
  WorkspaceCleanupRemoveOptions,
  WorkspaceCleanupRemoveResult
} from '@/store/slices/workspace-cleanup-removal'
import { translate } from '@/i18n/i18n'
import { sortWorkspaceDescendantsFirst } from '@/lib/strict-descendant-path-index'
import {
  getWorkspaceCleanupCandidateHostId,
  getWorkspaceCleanupCandidateIdentity
} from '../../../../shared/workspace-cleanup-host-identity'
import {
  getSkippedAncestorMessage,
  areWorkspaceCleanupBlockersProvisional,
  WorkspaceCleanupBlockerIndex,
  type SkippedWorkspaceCleanupAncestor
} from './workspace-cleanup-ancestor-skips'
import { createPostBatchLateSettlementReporter } from './workspace-cleanup-post-batch-late-settlement'
import {
  getWorkspaceCleanupTimeoutFailure,
  trackWorkspaceCleanupLateSettlement,
  waitForWorkspaceCleanupRemovalWithTimeout,
  type WorkspaceCleanupLateSettlementReporter,
  type WorkspaceCleanupLateSettlementTracker
} from './workspace-cleanup-removal-settlement'
import { showWorkspaceCleanupRemovalResultToasts } from './workspace-cleanup-removal-toasts'
import {
  removeArrayEntry,
  reportLateWorkspaceCleanupResult
} from './workspace-cleanup-late-result-report'
import { notifyWorkspaceCleanupRowObserver } from './workspace-cleanup-row-observer'
import { reclassifySkippedWorkspaceCleanupAncestors } from './workspace-cleanup-skipped-ancestor-reclassification'

const DEFAULT_WORKSPACE_CLEANUP_REMOVAL_TIMEOUT_MS = 120_000
const DEFAULT_WORKSPACE_CLEANUP_SETTLEMENT_GRACE_MS = 5_000

export type WorkspaceCleanupRemovalProgress = {
  totalCount: number
  processedCount: number
  removedCount: number
  failedCount: number
}

export type WorkspaceCleanupBackgroundRemovalArgs = {
  candidates: readonly WorkspaceCleanupCandidate[]
  removeCandidates: (
    worktreeIds: readonly string[],
    options?: WorkspaceCleanupRemoveOptions
  ) => Promise<WorkspaceCleanupRemoveResult>
  onProgress?: (progress: WorkspaceCleanupRemovalProgress) => void
  onResult?: (result: WorkspaceCleanupRemoveResult) => void
  // IPC cannot be canceled; timeout is provisional until authoritative settlement replaces its UI.
  onLateResult?: (result: WorkspaceCleanupRemoveResult) => void
  onError?: (error: unknown) => void
  canReportFailure?: (identity: string) => boolean
  // Report preflight/nested-workspace failures immediately so queued overlays clear before batch completion.
  onRowFailed?: (failure: WorkspaceCleanupFailure) => void
  /** Rows delete one at a time; these let a step show which row is current and which finished. */
  onRowStarted?: (candidate: WorkspaceCleanupCandidate) => void
  onRowRemoved?: (candidate: WorkspaceCleanupCandidate) => void
  removalTimeoutMs?: number
  removalSettlementGraceMs?: number
  snapshotPruneBatch?: {
    batchId: string
    begin: () => Promise<void>
    finish: () => Promise<void>
  }
  getRemoveOptions?: (candidate: WorkspaceCleanupCandidate) => WorkspaceCleanupRemoveOptions
}

export function startWorkspaceCleanupBackgroundRemoval({
  candidates,
  removeCandidates,
  onProgress,
  onResult,
  onLateResult,
  onError,
  canReportFailure,
  onRowFailed,
  onRowStarted,
  onRowRemoved,
  removalTimeoutMs = DEFAULT_WORKSPACE_CLEANUP_REMOVAL_TIMEOUT_MS,
  removalSettlementGraceMs = DEFAULT_WORKSPACE_CLEANUP_SETTLEMENT_GRACE_MS,
  snapshotPruneBatch,
  getRemoveOptions
}: WorkspaceCleanupBackgroundRemovalArgs): void {
  if (candidates.length === 0) {
    try {
      onResult?.({ removedIds: [], removedIdentities: [], failures: [] })
    } catch (callbackError) {
      console.error('Workspace cleanup result callback failed', callbackError)
    }
    return
  }

  const removedIds: string[] = []
  const removedIdentities: string[] = []
  const failures: WorkspaceCleanupFailure[] = []
  const preservedBranches: NonNullable<WorkspaceCleanupRemoveResult['preservedBranches']> = []
  const blockerIndex = new WorkspaceCleanupBlockerIndex()
  const lateSettlementTrackers: WorkspaceCleanupLateSettlementTracker[] = []
  // Past-deadline rows still remove; ancestor skips and toasts must not call them definitive failures.
  const provisionallyBlocked = new Set<WorkspaceCleanupCandidate>()
  const pendingSettlementFailures = new Set<WorkspaceCleanupFailure>()
  const skippedAncestors: SkippedWorkspaceCleanupAncestor[] = []
  let processedCount = 0

  const emitProgress = (): void => {
    onProgress?.({
      totalCount: candidates.length,
      processedCount,
      removedCount: removedIds.length,
      failedCount: failures.length
    })
  }

  const reportFailures = (rowFailures: readonly WorkspaceCleanupFailure[]): void => {
    for (const failure of rowFailures) {
      failures.push(failure)
      notifyWorkspaceCleanupRowObserver(onRowFailed, failure)
    }
  }

  const detachAllLateResultReconcilers = (
    getReportAfterBatchResult?: (
      candidate: WorkspaceCleanupLateSettlementTracker['candidate']
    ) => WorkspaceCleanupLateSettlementReporter
  ): void => {
    for (const tracker of lateSettlementTrackers) {
      tracker.detach(getReportAfterBatchResult?.(tracker.candidate))
    }
  }

  emitProgress()

  // Preserve child-before-parent deletion order even with per-row progress.
  const queue = sortWorkspaceDescendantsFirst([...candidates])
  let queueIndex = 0

  const skipBlockedAncestor = (
    candidate: WorkspaceCleanupCandidate,
    blockers: ReadonlySet<WorkspaceCleanupCandidate>
  ): void => {
    const provisional = areWorkspaceCleanupBlockersProvisional(blockers, provisionallyBlocked)
    const failure: WorkspaceCleanupFailure = {
      worktreeId: candidate.worktreeId,
      executionHostId: getWorkspaceCleanupCandidateHostId(candidate),
      displayName: candidate.displayName,
      ...(provisional ? { provisional: true } : {}),
      message: getSkippedAncestorMessage(provisional)
    }
    if (provisional) {
      provisionallyBlocked.add(candidate)
    }
    blockerIndex.add(candidate)
    skippedAncestors.push({ candidate, failure, provisional })
    reportFailures([failure])
    processedCount += 1
    emitProgress()
  }

  // Recompute ancestor skips from current blockers so late child success can unblock retries.
  const resettleSkippedAncestors = (): void => {
    const { unblocked, updatedFailures } = reclassifySkippedWorkspaceCleanupAncestors({
      skippedAncestors,
      blockerIndex,
      provisionallyBlocked,
      failures
    })
    for (const failure of updatedFailures) {
      notifyWorkspaceCleanupRowObserver(onRowFailed, failure)
    }
    if (unblocked.length > 0) {
      processedCount -= unblocked.length
      queue.splice(queueIndex, 0, ...sortWorkspaceDescendantsFirst(unblocked))
    }
  }

  void (async () => {
    let snapshotPruneBatchActive = false
    const finishSnapshotPruneBatch = async (): Promise<void> => {
      if (snapshotPruneBatchActive && snapshotPruneBatch) {
        snapshotPruneBatchActive = false
        try {
          await snapshotPruneBatch.finish()
        } catch (error) {
          console.warn('Failed to finish workspace cleanup snapshot prune batch:', error)
        }
      }
    }
    if (snapshotPruneBatch) {
      try {
        await snapshotPruneBatch.begin()
        snapshotPruneBatchActive = true
      } catch (error) {
        console.warn('Failed to begin workspace cleanup snapshot prune batch:', error)
      }
    }
    try {
      while (true) {
        if (queueIndex === queue.length && snapshotPruneBatchActive) {
          await finishSnapshotPruneBatch()
        }
        if (queueIndex === queue.length) {
          break
        }
        const candidate = queue[queueIndex++]
        if (canReportFailure?.(getWorkspaceCleanupCandidateIdentity(candidate)) === false) {
          blockerIndex.add(candidate)
          processedCount += 1
          emitProgress()
          continue
        }
        const blockers = blockerIndex.findDescendants(candidate)
        if (blockers?.size) {
          skipBlockedAncestor(candidate, blockers)
          continue
        }
        try {
          notifyWorkspaceCleanupRowObserver(onRowStarted, candidate)
          const outcome = await waitForWorkspaceCleanupRemovalWithTimeout(
            removeCandidates([candidate.worktreeId], {
              approvedCandidates: [candidate],
              ...getRemoveOptions?.(candidate),
              ...(snapshotPruneBatchActive && snapshotPruneBatch
                ? { snapshotPruneBatchId: snapshotPruneBatch.batchId }
                : {})
            }),
            removalTimeoutMs,
            removalSettlementGraceMs
          )
          if (outcome.status === 'rejected') {
            throw outcome.error
          }
          if (outcome.status === 'unresolved') {
            const timeoutFailure = getWorkspaceCleanupTimeoutFailure(candidate)
            blockerIndex.add(candidate)
            provisionallyBlocked.add(candidate)
            pendingSettlementFailures.add(timeoutFailure)
            reportFailures([timeoutFailure])
            // Retain authoritative IPC settlement after timeout without prematurely unblocking ancestors; post-batch reporting still reclassifies skips.
            lateSettlementTrackers.push(
              trackWorkspaceCleanupLateSettlement(outcome.settlement, candidate, (lateResult) => {
                removeArrayEntry(failures, timeoutFailure)
                pendingSettlementFailures.delete(timeoutFailure)
                provisionallyBlocked.delete(candidate)
                removedIds.push(...lateResult.removedIds)
                removedIdentities.push(...(lateResult.removedIdentities ?? []))
                preservedBranches.push(...(lateResult.preservedBranches ?? []))
                reportFailures(lateResult.failures)
                if (lateResult.failures.length === 0) {
                  blockerIndex.remove(candidate)
                  notifyWorkspaceCleanupRowObserver(onRowRemoved, candidate)
                }
                resettleSkippedAncestors()
                emitProgress()
              })
            )
            continue
          }
          const result = outcome.result
          removedIds.push(...result.removedIds)
          removedIdentities.push(...(result.removedIdentities ?? []))
          preservedBranches.push(...(result.preservedBranches ?? []))
          reportFailures(result.failures)
          if (result.failures.length > 0) {
            blockerIndex.add(candidate)
          } else {
            notifyWorkspaceCleanupRowObserver(onRowRemoved, candidate)
          }
        } catch (error: unknown) {
          blockerIndex.add(candidate)
          reportFailures([
            {
              worktreeId: candidate.worktreeId,
              executionHostId: getWorkspaceCleanupCandidateHostId(candidate),
              displayName: candidate.displayName,
              message: error instanceof Error ? error.message : String(error)
            }
          ])
        } finally {
          processedCount += 1
          emitProgress()
        }
      }
    } finally {
      if (snapshotPruneBatchActive) {
        await finishSnapshotPruneBatch()
      }
    }

    detachAllLateResultReconcilers(
      createPostBatchLateSettlementReporter({
        skippedAncestors,
        provisionallyBlocked,
        removeCandidates,
        removalTimeoutMs,
        removalSettlementGraceMs,
        canRetryAncestor: canReportFailure,
        onRowStarted: (candidate) => notifyWorkspaceCleanupRowObserver(onRowStarted, candidate),
        reportResult: (result, pending) =>
          reportLateWorkspaceCleanupResult(result, onLateResult, pending, canReportFailure)
      })
    )
    blockerIndex.clear()
    const result: WorkspaceCleanupRemoveResult = {
      removedIds,
      removedIdentities,
      failures,
      ...(preservedBranches.length > 0 ? { preservedBranches } : {})
    }
    try {
      onResult?.(result)
    } catch (callbackError) {
      console.error('Workspace cleanup result callback failed', callbackError)
    }

    showWorkspaceCleanupRemovalResultToasts(result, pendingSettlementFailures, canReportFailure)
  })().catch((error: unknown) => {
    detachAllLateResultReconcilers()
    blockerIndex.clear()
    onError?.(error)
    toast.error(
      translate(
        'auto.components.workspace.cleanup.backgroundRemoval.error',
        'Workspace cleanup failed'
      ),
      {
        description: error instanceof Error ? error.message : String(error)
      }
    )
  })
}
