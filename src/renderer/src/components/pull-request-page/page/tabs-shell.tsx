import React from 'react'
import { FileText, ListChecks, MessageSquare, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  resolvePullRequestRepo,
  type GitHubWorkItemProjectOrigin,
  type ItemDialogTab
} from '@/components/github/github-work-item-identity'
import { translate } from '@/i18n/i18n'
import type {
  GitHubWorkItem,
  GitHubWorkItemDetails
} from '../../../../../shared/github/work-item-types'
import type { PRCheckDetail } from '../../../../../shared/github/check-types'
import type { PRComment } from '../../../../../shared/github/comment-types'
import type { TaskSourceContext } from '../../../../../shared/task-source-context'
import type { GitHubWorkItemDetailProps } from '@/components/github/work-item-detail/detail-props'
import { canUseGitHubRepoContext } from '@/lib/github-source-runtime-context'
import { PRAssigneesPanel } from '@/components/github/PRAssigneesPanel'
import { ConversationTab } from '@/components/github/work-item-detail/conversation/tab'
import {
  patchCachedPRChecks,
  patchCachedPRReviewRequests
} from '@/components/github/work-item-detail/details-cache'
import { PRReviewersPanel } from '../reviewers/panel'
import { ChecksTab } from '../checks/tab'
import { PRFilesCombinedDiffViewer } from '../files/combined-diff-viewer'
import { ReviewLoading } from '@/components/review-loading'

export function PullRequestPageTabs({
  tab,
  onTabChange,
  workItem,
  displayWorkItem,
  repoPath,
  effectiveRepoId,
  sourceContext,
  projectOrigin,
  loading,
  detailsLoaded,
  details,
  detailsCacheKey,
  refreshingDetails,
  refreshDetails,
  pendingViewedPaths,
  invalidateCurrentDetailsCache,
  appendOptimisticComment,
  handlePRFileViewedChange,
  onReviewRequestsChange
}: {
  tab: ItemDialogTab
  onTabChange: (value: ItemDialogTab) => void
  workItem: GitHubWorkItem
  displayWorkItem: GitHubWorkItem
  repoPath: string | null
  effectiveRepoId: string | null
  sourceContext?: TaskSourceContext | null
  projectOrigin: GitHubWorkItemProjectOrigin | undefined
  loading: boolean
  detailsLoaded: boolean
  details: GitHubWorkItemDetails | null
  detailsCacheKey: string | null
  pendingViewedPaths: Set<string>
  refreshingDetails: boolean
  refreshDetails: () => void
  invalidateCurrentDetailsCache: () => void
  appendOptimisticComment: (comment: PRComment) => void
  handlePRFileViewedChange: (path: string, viewed: boolean) => Promise<boolean>
  onReviewRequestsChange?: GitHubWorkItemDetailProps['onReviewRequestsChange']
}): React.JSX.Element {
  const files = details?.files ?? []
  const checks = details?.checks ?? []
  const checksLoading = loading || !detailsLoaded
  const handleChecksUpdated = (nextChecks: PRCheckDetail[]): void => {
    if (detailsCacheKey) {
      patchCachedPRChecks(detailsCacheKey, nextChecks)
    }
  }

  return (
    <Tabs
      value={tab}
      onValueChange={(value) => onTabChange(value as ItemDialogTab)}
      className="flex h-full min-h-0 flex-col gap-0"
    >
      {/* Why: the line variant already underlines the active tab via ::after; a second border would box the trigger. */}
      <TabsList
        variant="line"
        className="mx-0 justify-start gap-2 border-b border-border/60 bg-transparent px-6"
      >
        <TabsTrigger value="conversation" className="px-3 py-2.5">
          <MessageSquare className="size-3.5" />
          {translate('auto.components.PullRequestPage.9e8d45700e', 'Conversation')}
        </TabsTrigger>
        <TabsTrigger value="checks" className="px-3 py-2.5">
          <ListChecks className="size-3.5" />
          {translate('auto.components.PullRequestPage.94d95cf1f7', 'Checks')}
          {checks.length > 0 && (
            <span className="ml-1 rounded-full bg-muted px-1.5 text-2xs text-muted-foreground">
              {checks.length}
            </span>
          )}
        </TabsTrigger>
        <TabsTrigger value="files" className="px-3 py-2.5">
          <FileText className="size-3.5" />
          {translate('auto.components.PullRequestPage.4d18310d55', 'Files changed')}
          {files.length > 0 && (
            <span className="ml-1 rounded-full bg-muted px-1.5 text-2xs text-muted-foreground">
              {files.length}
            </span>
          )}
        </TabsTrigger>
      </TabsList>

      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-sleek">
        <TabsContent value="conversation" className="mt-0">
          <ConversationTab
            item={displayWorkItem}
            repoPath={repoPath}
            repoId={effectiveRepoId}
            sourceContext={sourceContext}
            projectOrigin={projectOrigin}
            details={details}
            detailsCacheKey={detailsCacheKey}
            loading={loading}
            detailsLoaded={detailsLoaded}
            onCommentAdded={appendOptimisticComment}
            sidebar={
              <div className="flex h-fit flex-col gap-5 xl:sticky xl:top-4">
                <PRAssigneesPanel
                  item={displayWorkItem}
                  repoPath={repoPath}
                  projectOrigin={projectOrigin}
                  sourceContext={sourceContext}
                  onMutated={invalidateCurrentDetailsCache}
                />
                <PRReviewersPanel
                  item={displayWorkItem}
                  loading={loading}
                  repoPath={repoPath}
                  sourceContext={sourceContext}
                  projectOrigin={projectOrigin}
                  onReviewersRequested={(nextReviewRequests) => {
                    if (detailsCacheKey) {
                      patchCachedPRReviewRequests(detailsCacheKey, nextReviewRequests)
                    }
                    onReviewRequestsChange?.(
                      { id: workItem.id, repoId: workItem.repoId },
                      nextReviewRequests
                    )
                  }}
                />
                <aside className="overflow-hidden rounded-lg border border-border/50 bg-card shadow-xs">
                  <ChecksTab
                    item={displayWorkItem}
                    repoPath={repoPath}
                    repoId={effectiveRepoId}
                    sourceContext={sourceContext}
                    headSha={details?.headSha}
                    checks={checks}
                    loading={checksLoading}
                    refreshingDetails={refreshingDetails}
                    onRefreshDetails={refreshDetails}
                    onChecksUpdated={handleChecksUpdated}
                  />
                </aside>
              </div>
            }
          />
        </TabsContent>

        <TabsContent value="checks" className="mt-0">
          <ChecksTab
            item={displayWorkItem}
            repoPath={repoPath}
            repoId={effectiveRepoId}
            sourceContext={sourceContext}
            headSha={details?.headSha}
            checks={checks}
            loading={checksLoading}
            variant="page"
            refreshingDetails={refreshingDetails}
            onRefreshDetails={refreshDetails}
            onChecksUpdated={handleChecksUpdated}
          />
        </TabsContent>

        <TabsContent value="files" className="mt-0 h-full min-h-0 overflow-hidden">
          {loading && files.length === 0 ? (
            <ReviewLoading section="files" />
          ) : !canUseGitHubRepoContext(repoPath, sourceContext) ? (
            // Why: without a repo path or runtime host, diff loads and review comments would both fail silently.
            <div className="px-4 py-10 text-center text-xs text-muted-foreground">
              {translate(
                'auto.components.GitHubItemDialog.00f55cc17b',
                'Repository access is unavailable for this pull request.'
              )}
            </div>
          ) : details?.filesUnavailable && files.length === 0 ? (
            // Why: fetch failed (rate limit/auth/unresolved remote); offer retry instead of implying the PR is empty.
            <div className="flex flex-col items-center gap-3 px-4 py-10 text-center">
              <div className="text-xs text-muted-foreground">
                {translate(
                  'auto.components.PullRequestPage.filesUnavailable',
                  "Couldn't load changed files."
                )}
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={refreshDetails}
                disabled={refreshingDetails}
              >
                <RefreshCw className="size-3.5" />
                {translate('auto.components.PullRequestPage.filesRetry', 'Retry')}
              </Button>
            </div>
          ) : files.length === 0 ? (
            <div className="px-4 py-10 text-center text-xs text-muted-foreground">
              {translate('auto.components.PullRequestPage.6ad2c1ab9c', 'No files changed.')}
            </div>
          ) : (
            <PRFilesCombinedDiffViewer
              files={files}
              comments={details?.comments ?? []}
              repoPath={repoPath ?? ''}
              repoId={effectiveRepoId ?? ''}
              sourceContext={sourceContext}
              prNumber={workItem.number}
              prRepo={resolvePullRequestRepo(workItem, projectOrigin)}
              prUrl={workItem.url}
              headSha={details?.headSha}
              baseSha={details?.baseSha}
              pendingViewedPaths={pendingViewedPaths}
              onCommentAdded={appendOptimisticComment}
              onViewedChange={handlePRFileViewedChange}
            />
          )}
        </TabsContent>
      </div>
    </Tabs>
  )
}
