import { sortWorkspaceDescendantsFirst } from '@/lib/strict-descendant-path-index'
import type { WorkspaceCleanupCandidate } from '../../../../shared/workspace-cleanup'
import type {
  WorkspaceCleanupFailure,
  WorkspaceCleanupRemoveOptions,
  WorkspaceCleanupRemoveResult
} from '@/store/slices/workspace-cleanup-removal'
import {
  areWorkspaceCleanupBlockersProvisional,
  getSkippedAncestorMessage,
  getWorkspaceCleanupCandidatePathKey,
  hasStrictWorkspaceCleanupAncestorIn,
  WorkspaceCleanupBlockerIndex,
  type SkippedWorkspaceCleanupAncestor
} from './workspace-cleanup-ancestor-skips'
import {
  getWorkspaceCleanupTimeoutFailure,
  trackWorkspaceCleanupLateSettlement,
  waitForWorkspaceCleanupRemovalWithTimeout,
  type WorkspaceCleanupLateSettlementCandidate,
  type WorkspaceCleanupLateSettlementReporter
} from './workspace-cleanup-removal-settlement'
import { reclassifySkippedWorkspaceCleanupAncestors } from './workspace-cleanup-skipped-ancestor-reclassification'
import {
  getWorkspaceCleanupCandidateHostId,
  getWorkspaceCleanupCandidateIdentity
} from '../../../../shared/workspace-cleanup-host-identity'

type WorkspaceCleanupRemoveCandidates = (
  worktreeIds: readonly string[],
  options?: WorkspaceCleanupRemoveOptions
) => Promise<WorkspaceCleanupRemoveResult>

type PostBatchLateSettlementState = {
  skippedAncestors: SkippedWorkspaceCleanupAncestor[]
  blockerIndex: WorkspaceCleanupBlockerIndex
  failures: WorkspaceCleanupFailure[]
  supersededTimeouts: WeakSet<WorkspaceCleanupFailure>
  provisionallyBlocked: Set<WorkspaceCleanupCandidate>
  removeCandidates: WorkspaceCleanupRemoveCandidates | null
  removalTimeoutMs: number
  removalSettlementGraceMs: number
  canRetryAncestor?: (identity: string) => boolean
  onRowStarted: ((candidate: WorkspaceCleanupCandidate) => void) | undefined
}

export type PostBatchLateSettlementResultReporter = (
  result: WorkspaceCleanupRemoveResult,
  pendingSettlementFailures?: ReadonlySet<WorkspaceCleanupFailure>
) => void

export type PostBatchLateSettlementReporterSelector = (
  candidate: WorkspaceCleanupLateSettlementCandidate
) => WorkspaceCleanupLateSettlementReporter

export function createPostBatchLateSettlementReporter({
  skippedAncestors,
  provisionallyBlocked,
  removeCandidates,
  removalTimeoutMs,
  removalSettlementGraceMs,
  reportResult,
  canRetryAncestor,
  onRowStarted
}: {
  skippedAncestors: readonly SkippedWorkspaceCleanupAncestor[]
  provisionallyBlocked: ReadonlySet<WorkspaceCleanupCandidate>
  removeCandidates: WorkspaceCleanupRemoveCandidates
  removalTimeoutMs: number
  removalSettlementGraceMs: number
  reportResult: PostBatchLateSettlementResultReporter
  canRetryAncestor?: (identity: string) => boolean
  /** Fires when an unblocked ancestor's automatic delete starts, so its row starts a new generation. */
  onRowStarted?: (candidate: WorkspaceCleanupCandidate) => void
}): PostBatchLateSettlementReporterSelector {
  // Detached IPC may outlive the dialog; retain unresolved blockers/skips, never completed result arrays.
  const retainedSkippedAncestors = skippedAncestors
    .filter((entry) => entry.provisional)
    .map((entry) => ({ ...entry, failure: { ...entry.failure } }))
  const blockerIndex = new WorkspaceCleanupBlockerIndex()
  const retainedCandidates = new Set<WorkspaceCleanupCandidate>()
  const retainedCandidateIdentities = new Set<string>()
  if (retainedSkippedAncestors.length > 0) {
    const ancestorPaths = new Set(
      retainedSkippedAncestors.map(({ candidate }) =>
        getWorkspaceCleanupCandidatePathKey(candidate)
      )
    )
    for (const { candidate } of retainedSkippedAncestors) {
      retainedCandidates.add(candidate)
    }
    for (const candidate of provisionallyBlocked) {
      if (
        retainedCandidates.has(candidate) ||
        hasStrictWorkspaceCleanupAncestorIn(candidate, ancestorPaths)
      ) {
        retainedCandidates.add(candidate)
        retainedCandidateIdentities.add(getWorkspaceCleanupCandidateIdentity(candidate))
        blockerIndex.add(candidate)
      }
    }
  }
  const state: PostBatchLateSettlementState = {
    skippedAncestors: retainedSkippedAncestors,
    blockerIndex,
    failures: retainedSkippedAncestors.map((entry) => entry.failure),
    supersededTimeouts: new WeakSet(),
    provisionallyBlocked: retainedCandidates,
    removeCandidates,
    removalTimeoutMs,
    removalSettlementGraceMs,
    canRetryAncestor,
    onRowStarted
  }
  let reconcileChain: Promise<void> = Promise.resolve()
  const reportLateSettlement: WorkspaceCleanupLateSettlementReporter = (candidate, result) => {
    // Queue reconciliation before synchronous reporting so presentation errors cannot suppress ancestor retries.
    reconcileChain = reconcileChain
      .then(async () => {
        const reconciled = await reconcilePostBatchLateSettlement(
          state,
          candidate,
          result,
          reportLateSettlement
        )
        const failures = reconciled.result.failures.filter(
          (failure) => !state.supersededTimeouts.has(failure)
        )
        if (reconciled.result.removedIds.length > 0 || failures.length > 0) {
          reportResult({ ...reconciled.result, failures }, reconciled.pendingSettlementFailures)
        }
      })
      .catch((error: unknown) => {
        console.error('Workspace cleanup post-batch late settlement failed', error)
      })
    reportResult(result)
  }
  const reportWithoutReconciliation: WorkspaceCleanupLateSettlementReporter = (
    _candidate,
    result
  ) => {
    reportResult(result)
  }
  return (candidate) =>
    retainedCandidateIdentities.has(getWorkspaceCleanupCandidateIdentity(candidate))
      ? reportLateSettlement
      : reportWithoutReconciliation
}

async function reconcilePostBatchLateSettlement(
  state: PostBatchLateSettlementState,
  settledCandidateIdentity: WorkspaceCleanupLateSettlementCandidate,
  lateResult: WorkspaceCleanupRemoveResult,
  reportLateSettlement: WorkspaceCleanupLateSettlementReporter
): Promise<{
  result: WorkspaceCleanupRemoveResult
  pendingSettlementFailures?: ReadonlySet<WorkspaceCleanupFailure>
}> {
  const settledIdentity = getWorkspaceCleanupCandidateIdentity(settledCandidateIdentity)
  const settledCandidate = state.blockerIndex.findByIdentity(settledIdentity)
  if (settledCandidate) {
    state.provisionallyBlocked.delete(settledCandidate)
    if (lateResult.failures.length === 0) {
      state.blockerIndex.remove(settledCandidate)
    }
  }

  const removedIds: string[] = []
  const removedIdentities: string[] = []
  const lateFailures: WorkspaceCleanupFailure[] = []
  const pendingSettlementFailures = new Set<WorkspaceCleanupFailure>()

  const { unblocked, updatedFailures } = reclassifySkippedWorkspaceCleanupAncestors({
    skippedAncestors: state.skippedAncestors,
    blockerIndex: state.blockerIndex,
    provisionallyBlocked: state.provisionallyBlocked,
    failures: state.failures
  })
  lateFailures.push(...updatedFailures)

  // Retry deepest descendants first so failed parents block ancestors before their retries.
  for (const ancestor of sortWorkspaceDescendantsFirst(unblocked)) {
    if (state.canRetryAncestor?.(getWorkspaceCleanupCandidateIdentity(ancestor)) === false) {
      state.blockerIndex.add(ancestor)
      continue
    }
    const blockers = state.blockerIndex.findDescendants(ancestor)
    if (blockers?.size) {
      const provisional = areWorkspaceCleanupBlockersProvisional(
        blockers,
        state.provisionallyBlocked
      )
      const failure: WorkspaceCleanupFailure = {
        worktreeId: ancestor.worktreeId,
        executionHostId: getWorkspaceCleanupCandidateHostId(ancestor),
        displayName: ancestor.displayName,
        ...(provisional ? { provisional: true } : {}),
        message: getSkippedAncestorMessage(provisional)
      }
      if (provisional) {
        state.provisionallyBlocked.add(ancestor)
      }
      state.blockerIndex.add(ancestor)
      state.skippedAncestors.push({ candidate: ancestor, failure, provisional })
      state.failures.push(failure)
      lateFailures.push(failure)
      continue
    }

    const removeCandidates = state.removeCandidates
    if (!removeCandidates) {
      continue
    }
    let removal: Promise<WorkspaceCleanupRemoveResult>
    try {
      state.onRowStarted?.(ancestor)
      removal = removeCandidates([ancestor.worktreeId], {
        approvedCandidates: [ancestor]
      })
    } catch (error: unknown) {
      state.blockerIndex.add(ancestor)
      lateFailures.push({
        worktreeId: ancestor.worktreeId,
        executionHostId: getWorkspaceCleanupCandidateHostId(ancestor),
        displayName: ancestor.displayName,
        message: error instanceof Error ? error.message : String(error)
      })
      continue
    }
    const outcome = await waitForWorkspaceCleanupRemovalWithTimeout(
      removal,
      state.removalTimeoutMs,
      state.removalSettlementGraceMs
    )
    if (outcome.status === 'unresolved') {
      const timeoutFailure = getWorkspaceCleanupTimeoutFailure(ancestor)
      state.blockerIndex.add(ancestor)
      state.provisionallyBlocked.add(ancestor)
      lateFailures.push(timeoutFailure)
      pendingSettlementFailures.add(timeoutFailure)
      const tracker = trackWorkspaceCleanupLateSettlement(outcome.settlement, ancestor, () => {})
      tracker.detach((candidate, result) => {
        // This result can reach Browse before an accumulated timeout from the same retry.
        state.supersededTimeouts.add(timeoutFailure)
        reportLateSettlement(candidate, result)
      })
      continue
    }
    const result =
      outcome.status === 'fulfilled'
        ? outcome.result
        : {
            removedIds: [],
            removedIdentities: [],
            failures: [
              {
                worktreeId: ancestor.worktreeId,
                executionHostId: getWorkspaceCleanupCandidateHostId(ancestor),
                displayName: ancestor.displayName,
                message:
                  outcome.error instanceof Error ? outcome.error.message : String(outcome.error)
              }
            ]
          }
    removedIds.push(...result.removedIds)
    removedIdentities.push(...(result.removedIdentities ?? []))
    if (result.failures.length > 0) {
      state.blockerIndex.add(ancestor)
      lateFailures.push(...result.failures)
    }
  }

  releaseSettledPostBatchState(state)
  return {
    result: { removedIds, removedIdentities, failures: lateFailures },
    pendingSettlementFailures:
      pendingSettlementFailures.size > 0 ? pendingSettlementFailures : undefined
  }
}

function releaseSettledPostBatchState(state: PostBatchLateSettlementState): void {
  if (state.skippedAncestors.some((entry) => entry.provisional)) {
    return
  }
  // Once ancestor state cannot change, remaining settlements report independently without retaining batch/candidate state.
  state.skippedAncestors.length = 0
  state.blockerIndex.clear()
  state.failures.length = 0
  state.provisionallyBlocked.clear()
  state.removeCandidates = null
  state.onRowStarted = undefined
}
