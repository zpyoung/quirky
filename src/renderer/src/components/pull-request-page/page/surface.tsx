import React, { useCallback, useEffect, useState } from 'react'
import {
  normalizeItemDialogTab,
  type ItemDialogTab
} from '@/components/github/github-work-item-identity'
import { useGitHubAttachedWorkspace } from '@/components/github/work-item-detail/use-attached-workspace'
import { useGitHubWorkItemDetails } from '@/components/github/work-item-detail/use-work-item-details'
import { HostedReviewSitterPullRequestPanel } from '@/fork-hosted-review-sitter/HostedReviewSitterPullRequestPanel'
import { useClearStuckBodyPointerEvents } from '@/hooks/use-clear-stuck-body-pointer-events'
import type { GitHubWorkItem } from '../../../../../shared/github/work-item-types'
import type { GitHubWorkItemDetailProps } from '@/components/github/work-item-detail/detail-props'
import { PRActionsPanel } from '../actions/panel'
import { PullRequestPageHeader } from './header'
import { PullRequestPageTabs } from './tabs-shell'
import { syncPullRequestFileViewed } from './viewed-sync'

/** Pull request detail; the Tasks page and the Project view dialog both render it. */
export default function PullRequestPage({
  workItem,
  ...props
}: GitHubWorkItemDetailProps): React.JSX.Element {
  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-background">
      {workItem ? <PullRequestSurface workItem={workItem} {...props} /> : null}
    </div>
  )
}

function PullRequestSurface({
  workItem,
  repoPath,
  repoId,
  sourceContext,
  initialTab,
  backLabel = 'Pull requests',
  projectOrigin,
  onUse,
  onReviewRequestsChange,
  onClose
}: GitHubWorkItemDetailProps & { workItem: GitHubWorkItem }): React.JSX.Element {
  const effectiveRepoId = repoId ?? workItem.repoId
  const tabResetKey = `${workItem.id}\0${initialTab ?? ''}`
  const [{ tab, resetKey }, setTabState] = useState(() => ({
    tab: normalizeItemDialogTab(workItem, initialTab),
    resetKey: tabResetKey
  }))
  if (resetKey !== tabResetKey) {
    // Why: reset during render so an item switch never paints the previous item's tab.
    setTabState({ tab: normalizeItemDialogTab(workItem, initialTab), resetKey: tabResetKey })
  }
  const setTab = (next: ItemDialogTab): void => setTabState({ tab: next, resetKey: tabResetKey })

  const { attachedWorkspace, attachedWorkspaceLabel, startWorkspace, openOrStartWorkspace } =
    useGitHubAttachedWorkspace(workItem, effectiveRepoId, onUse)
  const {
    details,
    detailsCacheKey,
    canUseDetailsRepoContext,
    loading,
    refreshing,
    error,
    detailsLoaded,
    displayWorkItem,
    localState,
    setLocalState,
    appendOptimisticComment,
    invalidateCurrentDetailsCache,
    refreshDetails
  } = useGitHubWorkItemDetails({
    workItem,
    repoPath,
    effectiveRepoId,
    sourceContext,
    projectOrigin
  })
  useClearStuckBodyPointerEvents(workItem)

  const reviewRequests = details?.item.reviewRequests
  useEffect(() => {
    if (reviewRequests !== undefined) {
      // Why: PR details can carry fresher reviewer metadata than the list row; push it back so the Tasks review chip isn't stale.
      onReviewRequestsChange?.({ id: workItem.id, repoId: workItem.repoId }, reviewRequests)
    }
  }, [reviewRequests, onReviewRequestsChange, workItem.id, workItem.repoId])

  const [pendingViewedPaths, setPendingViewedPaths] = useState<Set<string>>(() => new Set())
  const pullRequestId = details?.pullRequestId
  const handlePRFileViewedChange = useCallback(
    (path: string, viewed: boolean): Promise<boolean> =>
      syncPullRequestFileViewed({
        canUseDetailsRepoContext,
        pullRequestId,
        workItem,
        effectiveRepoId,
        path,
        viewed,
        detailsCacheKey,
        repoPath,
        sourceContext,
        projectOrigin,
        setPendingViewedPaths
      }),
    [
      canUseDetailsRepoContext,
      pullRequestId,
      detailsCacheKey,
      effectiveRepoId,
      projectOrigin,
      repoPath,
      sourceContext,
      workItem
    ]
  )

  return (
    <>
      <PullRequestPageHeader
        workItem={workItem}
        displayWorkItem={displayWorkItem}
        backLabel={backLabel}
        onClose={onClose}
        attachedWorkspaceLabel={attachedWorkspaceLabel}
        localState={localState}
        onOpenOrStartWorkspace={openOrStartWorkspace}
        onStartWorkspace={startWorkspace}
        statusActions={
          <PRActionsPanel
            key={workItem.id}
            item={displayWorkItem ?? workItem}
            headSha={details?.headSha}
            repoPath={repoPath}
            repoId={effectiveRepoId}
            sourceContext={sourceContext}
            projectOrigin={projectOrigin}
            localState={localState}
            onStateChange={setLocalState}
            onMutated={invalidateCurrentDetailsCache}
          />
        }
      />
      {projectOrigin ? null : (
        <HostedReviewSitterPullRequestPanel
          workItem={workItem}
          effectiveRepoId={effectiveRepoId}
          attachedWorkspace={attachedWorkspace}
        />
      )}
      <div className="min-h-0 flex-1">
        {error ? (
          <div className="px-4 py-6 text-[12px] text-destructive">{error}</div>
        ) : (
          <PullRequestPageTabs
            tab={tab}
            onTabChange={setTab}
            workItem={workItem}
            displayWorkItem={displayWorkItem ?? workItem}
            repoPath={repoPath}
            effectiveRepoId={effectiveRepoId}
            sourceContext={sourceContext}
            projectOrigin={projectOrigin}
            loading={loading}
            detailsLoaded={detailsLoaded}
            details={details}
            detailsCacheKey={detailsCacheKey}
            pendingViewedPaths={pendingViewedPaths}
            refreshingDetails={refreshing}
            refreshDetails={refreshDetails}
            invalidateCurrentDetailsCache={invalidateCurrentDetailsCache}
            appendOptimisticComment={appendOptimisticComment}
            handlePRFileViewedChange={handlePRFileViewedChange}
            onReviewRequestsChange={onReviewRequestsChange}
          />
        )}
      </div>
    </>
  )
}
