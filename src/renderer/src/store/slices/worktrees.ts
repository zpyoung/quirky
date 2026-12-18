import { createObserveTerminalGitHubPullRequestLink } from './worktrees/session/worktree-terminal-reference'
import type { StateCreator } from 'zustand'
import { createLocalModuleLifecycle } from '../../../../shared/local-modules/lifecycle'
import { localModuleLifecycle } from './worktrees-actions'
import type { AppState } from '../types'
import type { WorktreeSlice } from './worktree-helpers'
import { worktreeSliceInitialState } from './worktrees/session/worktree-slice-initial-state'
import { createFetchDetectedWorktrees } from './worktrees/listing/fetch-detected-worktrees'
import { createFetchWorktrees } from './worktrees/listing/fetch-worktrees'
import { createFetchAllWorktrees } from './worktrees/listing/fetch-all-worktrees'
import {
  createAssignWorktreeParent,
  createFetchWorktreeLineage,
  createUpdateWorktreeLineage
} from './worktrees/metadata/worktree-lineage-actions'
import { createUpdateWorktreeGitIdentity } from './worktrees/metadata/worktree-git-identity-update'
import {
  createUpdateWorktreeBaseStatus,
  createUpdateWorktreeRemoteBranchConflict
} from './worktrees/metadata/worktree-base-status'
import { createPrefetchWorktreeCreateBase } from './worktrees/create/prefetch-worktree-create-base'
import { createCreateWorktree } from './worktrees/create/create-worktree'
import {
  createBeginPendingWorktreeCreation,
  createRemovePendingWorktreeCreation,
  createSetActivePendingWorktreeCreation,
  createUpdatePendingWorktreeCreation
} from './worktrees/create/pending-worktree-creation'
import { createRemoveWorktree } from './worktrees/teardown/remove-worktree'
import {
  createClearWorktreeDeleteState,
  createMarkWorktreesDeleting,
  createMarkWorktreesQueuedForDeletion
} from './worktrees/teardown/worktree-delete-state'
import { createForceDeletePreservedBranch } from './worktrees/teardown/force-delete-preserved-branch'
import { createUpdateWorktreeMeta } from './worktrees/metadata/update-worktree-meta'
import { createEnsureHostedReviewPushTarget } from './worktrees/metadata/hosted-review-push-target-ensure'
import { createUpdateWorktreesMeta } from './worktrees/metadata/update-worktrees-meta'
import {
  guardUpdateWorktreeMetaHostStatus,
  guardUpdateWorktreesMetaHostStatus
} from './worktrees/metadata/foreign-host-status-guard'
import { createSetWorktreesPinnedAndReveal } from './worktrees/session/worktree-pin-reveal'
import { createBumpWorktreeActivity } from './worktrees/session/worktree-activity-bump'
import {
  createMarkWorktreeVisited,
  createPruneLastVisitedTimestamps,
  createSeedActiveWorktreeLastVisitedIfMissing
} from './worktrees/session/worktree-visit-recency'
import { createSetActiveWorktree } from './worktrees/session/set-active-worktree'
import { createSetActiveFolderWorkspace } from './worktrees/session/set-active-folder-workspace'
import {
  createRemountTerminalTabForRecovery,
  createSettleTerminalTabRecovery
} from './worktrees/session/worktree-slice-lookups'
import { createPurgeStaleRuntimeHostState } from './worktrees/teardown/purge-stale-runtime-host-state'
import { createMigrateWorktreeIdentity } from './worktrees/session/migrate-worktree-identity'

export type { WorktreeSlice, WorktreeDeleteState } from './worktree-helpers'
export { WORKTREE_REFRESH_CONCURRENCY } from './worktrees/listing/worktree-slice-constants'
export { acquireDetectedWorktreeRefreshLeaseForRepo } from './worktrees/listing/detected-worktree-refresh'
export {
  getHostedReviewLinkMutationGenerationForTests,
  getHostedReviewLinkWorktreeAliasCountForTests,
  resetHostedReviewLinkMutationGenerationForTests
} from './worktrees/metadata/hosted-review-link-mutation'
export {
  getDetachedHeadAutoDerivedDisplayNameForTests,
  setDetachedHeadAutoDerivedDisplayNameForTests
} from './worktrees/metadata/detached-head-display-name'
export { resetAuthoritativelyRemovedWorktreeMemoryForTests } from './worktrees/listing/authoritative-worktree-removal-memory'

export const createWorktreeSlice: StateCreator<AppState, [], [], WorktreeSlice> = (set, get) => {
  const { bind, runtime } = createLocalModuleLifecycle({ get, set }, localModuleLifecycle)
  const localModules: unknown = Reflect.get(globalThis, '__quirkyLocalModules')
  if (
    typeof localModules === 'object' &&
    localModules !== null &&
    'registerState' in localModules &&
    typeof localModules.registerState === 'function'
  ) {
    localModules.registerState('src/renderer/src/store/slices/worktrees-actions.ts', runtime)
  }

  return {
    ...worktreeSliceInitialState,
    fetchDetectedWorktrees: createFetchDetectedWorktrees(set, get),
    fetchWorktrees: createFetchWorktrees(set, get),
    fetchAllWorktrees: createFetchAllWorktrees(set, get),
    fetchWorktreeLineage: createFetchWorktreeLineage(set, get),
    updateWorktreeLineage: createUpdateWorktreeLineage(set, get),
    assignWorktreeParent: createAssignWorktreeParent(set, get),
    updateWorktreeGitIdentity: createUpdateWorktreeGitIdentity(set, get),
    updateWorktreeBaseStatus: createUpdateWorktreeBaseStatus(set, get),
    updateWorktreeRemoteBranchConflict: createUpdateWorktreeRemoteBranchConflict(set, get),
    prefetchWorktreeCreateBase: createPrefetchWorktreeCreateBase(set, get),
    createWorktree: createCreateWorktree(set, get),
    beginPendingWorktreeCreation: createBeginPendingWorktreeCreation(set, get),
    updatePendingWorktreeCreation: createUpdatePendingWorktreeCreation(set, get),
    removePendingWorktreeCreation: createRemovePendingWorktreeCreation(set, get),
    setActivePendingWorktreeCreation: createSetActivePendingWorktreeCreation(set, get),
    removeWorktree: createRemoveWorktree(set, get),
    markWorktreesDeleting: createMarkWorktreesDeleting(set, get),
    markWorktreesQueuedForDeletion: createMarkWorktreesQueuedForDeletion(set, get),
    forceDeletePreservedBranch: createForceDeletePreservedBranch(set, get),
    clearWorktreeDeleteState: createClearWorktreeDeleteState(set, get),
    updateWorktreeMeta: guardUpdateWorktreeMetaHostStatus(createUpdateWorktreeMeta(set, get), get),
    ensureHostedReviewPushTarget: createEnsureHostedReviewPushTarget(set, get),
    updateWorktreesMeta: guardUpdateWorktreesMetaHostStatus(
      createUpdateWorktreesMeta(set, get),
      get
    ),
    setWorktreesPinnedAndReveal: createSetWorktreesPinnedAndReveal(set, get),
    observeTerminalGitHubPullRequestLink: createObserveTerminalGitHubPullRequestLink(get),
    bumpWorktreeActivity: createBumpWorktreeActivity(set, get),
    markWorktreeVisited: createMarkWorktreeVisited(set, get),
    pruneLastVisitedTimestamps: createPruneLastVisitedTimestamps(set, get),
    seedActiveWorktreeLastVisitedIfMissing: createSeedActiveWorktreeLastVisitedIfMissing(set, get),
    setRenamingWorktreeId: bind((actions) => actions.setRenamingWorktreeId),
    remountTerminalTabForRecovery: createRemountTerminalTabForRecovery(set, get),
    settleTerminalTabRecovery: createSettleTerminalTabRecovery(set, get),
    setActiveWorktree: createSetActiveWorktree(set, get),
    setActiveFolderWorkspace: createSetActiveFolderWorkspace(set, get),
    allWorktrees: bind((actions) => actions.allWorktrees),
    getKnownWorktreeById: bind((actions) => actions.getKnownWorktreeById),
    purgeWorktreeTerminalState: bind((actions) => actions.purgeWorktreeTerminalState),
    purgeStaleRuntimeHostState: createPurgeStaleRuntimeHostState(set, get),
    migrateWorktreeIdentity: createMigrateWorktreeIdentity(set, get)
  }
}
