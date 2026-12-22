import React from 'react'
import { ConversationTab } from '@/components/github/work-item-detail/conversation/tab'
import type { GitHubWorkItemDetailProps } from '@/components/github/work-item-detail/detail-props'
import { useGitHubAttachedWorkspace } from '@/components/github/work-item-detail/use-attached-workspace'
import { useGitHubWorkItemDetails } from '@/components/github/work-item-detail/use-work-item-details'
import { useClearStuckBodyPointerEvents } from '@/hooks/use-clear-stuck-body-pointer-events'
import type { GitHubWorkItem } from '../../../../../shared/github/work-item-types'
import { GHEditSection } from '../edit-item-fields/gh-edit-section'
import { GitHubItemDialogIssueHeader } from './github-item-dialog-issue-header'

export function GitHubIssueDetail({
  workItem,
  repoPath,
  repoId,
  sourceContext,
  backLabel = 'Back',
  projectOrigin,
  onUse,
  onClose
}: GitHubWorkItemDetailProps & { workItem: GitHubWorkItem }): React.JSX.Element {
  const effectiveRepoId = repoId ?? workItem.repoId
  const { attachedWorkspaceLabel, startWorkspace, openOrStartWorkspace } =
    useGitHubAttachedWorkspace(workItem, effectiveRepoId, onUse)
  const {
    canUseDetailsRepoContext,
    detailsCacheKey,
    details,
    loading,
    error,
    detailsLoaded,
    displayWorkItem,
    localState,
    setLocalState,
    localLabels,
    setLocalLabels,
    appendOptimisticComment,
    invalidateCurrentDetailsCache
  } = useGitHubWorkItemDetails({
    workItem,
    repoPath,
    effectiveRepoId,
    sourceContext,
    projectOrigin
  })
  useClearStuckBodyPointerEvents(workItem)

  return (
    <div className="flex h-full min-h-0 flex-col">
      <GitHubItemDialogIssueHeader
        workItem={workItem}
        backLabel={backLabel}
        onClose={onClose}
        onOpenOrStartWorkspace={openOrStartWorkspace}
        onStartWorkspace={startWorkspace}
        localState={localState}
        effectiveRepoId={effectiveRepoId}
        repoPath={repoPath}
        attachedWorkspaceLabel={attachedWorkspaceLabel}
      />
      <div className="min-h-0 flex-1">
        {error ? (
          <div className="px-4 py-6 text-[12px] text-destructive">{error}</div>
        ) : (
          <div className="h-full min-h-0 overflow-y-auto scrollbar-sleek bg-background">
            {/* Why: full content width so the description isn't squeezed by a right rail; px-2 + ConversationTab px-4 = header px-6. */}
            <div className="w-full px-2 py-6">
              {(canUseDetailsRepoContext || projectOrigin) && (
                <div className="mb-5 border-b border-border/60 px-4 pb-5">
                  <GHEditSection
                    item={workItem}
                    repoPath={repoPath}
                    repoId={effectiveRepoId}
                    sourceContext={sourceContext}
                    projectOrigin={projectOrigin}
                    localState={localState}
                    localLabels={localLabels}
                    onStateChange={setLocalState}
                    onLabelsChange={setLocalLabels}
                    onMutated={invalidateCurrentDetailsCache}
                    assignees={details?.assignees ?? []}
                    attachedWorkspaceLabel={attachedWorkspaceLabel}
                  />
                </div>
              )}
              <ConversationTab
                item={displayWorkItem ?? workItem}
                repoPath={repoPath}
                repoId={effectiveRepoId}
                sourceContext={sourceContext}
                projectOrigin={projectOrigin}
                details={details}
                detailsCacheKey={detailsCacheKey}
                loading={loading}
                detailsLoaded={detailsLoaded}
                onCommentAdded={appendOptimisticComment}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
