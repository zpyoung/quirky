import React, { useCallback, useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { toast } from 'sonner'
import { resolveCommentReplyTarget } from '@/components/comment-reply-target-state'
import { runWorkItemBodyUpdate } from '@/components/github/github-work-item-edit-mutations'
import {
  parseOwnerRepoFromItemUrl,
  resolvePullRequestRepo,
  type GitHubWorkItemProjectOrigin
} from '@/components/github/github-work-item-identity'
import { ReviewLoading } from '@/components/review-loading'
import { useRepoAssignees } from '@/hooks/useIssueMetadata'
import { translate } from '@/i18n/i18n'
import {
  canUseGitHubRepoContext,
  getGitHubRepoRoutingTarget
} from '@/lib/github-source-runtime-context'
import { cn } from '@/lib/utils'
import { useAppStore } from '@/store'
import type { PRComment } from '../../../../../../shared/github/comment-types'
import type {
  GitHubWorkItem,
  GitHubWorkItemDetails
} from '../../../../../../shared/github/work-item-types'
import type { TaskSourceContext } from '../../../../../../shared/task-source-context'
import { patchCachedWorkItemBody } from '../details-cache'
import { buildMentionOptions } from '../mentions/options'
import { IssueActivity, PullRequestComments } from './activity'
import { GHCommentComposer } from './composer'
import type { ConversationThread } from './conversation-thread'
import { ConversationDescription } from './description'
import { postConversationReply } from './reply'

/** Description, activity and comment box for one issue or pull request. */
export function ConversationTab({
  item,
  repoPath,
  repoId: scopedRepoId,
  sourceContext,
  projectOrigin,
  details,
  detailsCacheKey,
  loading,
  detailsLoaded,
  onCommentAdded,
  sidebar
}: {
  item: GitHubWorkItem
  repoPath: string | null
  repoId: string | null
  sourceContext?: TaskSourceContext | null
  projectOrigin: GitHubWorkItemProjectOrigin | undefined
  details: GitHubWorkItemDetails | null
  detailsCacheKey: string | null
  loading: boolean
  detailsLoaded: boolean
  onCommentAdded: (comment: PRComment) => void
  /** Right column; the conversation takes the full width without one. */
  sidebar?: React.ReactNode
}): React.JSX.Element {
  const repoId = scopedRepoId ?? item.repoId
  const body = details?.body ?? ''
  const comments = useMemo(() => details?.comments ?? [], [details?.comments])
  const [requestedReplyTarget, setReplyingTo] = useState<number | null>(null)
  const replyingTo = resolveCommentReplyTarget(requestedReplyTarget, comments)
  const canUseRepoMutationContext = canUseGitHubRepoContext(repoPath, sourceContext)
  const ownerTarget = useAppStore(
    useShallow((s) => getGitHubRepoRoutingTarget(s, item.repoId, sourceContext))
  )
  const repoAssignees = useRepoAssignees(repoPath, item.repoId, { target: ownerTarget })
  const mentionOptions = useMemo(
    () =>
      buildMentionOptions({
        item,
        comments,
        participants: details?.participants ?? [],
        assignableUsers: repoAssignees.data
      }),
    [comments, details?.participants, item, repoAssignees.data]
  )
  // Why: Project views offer image and formatting controls; the Tasks pull request page offers @mentions.
  const richEditor = item.type === 'issue' || Boolean(projectOrigin)
  const bodySlug = useMemo(() => parseOwnerRepoFromItemUrl(item.url), [item.url])
  const prRepo = useMemo(() => resolvePullRequestRepo(item, projectOrigin), [item, projectOrigin])

  const saveBody = useCallback(
    async (nextBody: string): Promise<boolean> => {
      try {
        await runWorkItemBodyUpdate({
          item,
          repoPath,
          sourceContext,
          projectOrigin,
          body: nextBody,
          parsedSlug: prRepo
        })
      } catch (err) {
        toast.error(
          err instanceof Error
            ? err.message
            : translate(
                'auto.components.PullRequestPage.d94810f652',
                'Failed to update description.'
              )
        )
        return false
      }
      if (detailsCacheKey) {
        patchCachedWorkItemBody(detailsCacheKey, nextBody)
      }
      useAppStore.getState().recordFeatureInteraction('github-tasks')
      toast.success(translate('auto.components.PullRequestPage.9b4190dc98', 'Description updated.'))
      return true
    },
    [detailsCacheKey, item, prRepo, projectOrigin, repoPath, sourceContext]
  )

  const thread: ConversationThread = {
    richEditor,
    itemNumber: item.number,
    repoPath,
    repoId,
    sourceContext,
    prRepo,
    files: details?.files ?? [],
    headSha: details?.headSha,
    baseSha: details?.baseSha,
    markdownGitHubRepo: projectOrigin
      ? { owner: projectOrigin.owner, repo: projectOrigin.repo, host: projectOrigin.host }
      : bodySlug,
    mentionOptions,
    replyingTo,
    onToggleReply: (commentId) =>
      setReplyingTo((current) => (current === commentId ? null : commentId)),
    onSubmitReply: async (comment, replyBody) => {
      const posted = await postConversationReply({
        canUseRepoMutationContext,
        item,
        repoId,
        repoPath,
        sourceContext,
        prRepo,
        comment,
        replyBody,
        onCommentAdded
      })
      if (posted) {
        setReplyingTo((current) => (current === comment.id ? null : current))
      }
      return posted
    }
  }

  return (
    <div
      className={cn(
        'grid min-w-0 gap-5 px-4 py-4',
        sidebar && 'grid-cols-1 lg:grid-cols-[minmax(0,1fr)_280px]'
      )}
    >
      <div className="flex min-w-0 flex-col gap-4">
        <ConversationDescription
          key={item.id}
          item={item}
          body={body}
          attachmentImageUrls={details?.attachmentImageUrls}
          canEdit={Boolean(
            projectOrigin || (item.type === 'pr' ? bodySlug : canUseRepoMutationContext)
          )}
          richEditor={richEditor}
          loading={loading}
          detailsLoaded={detailsLoaded}
          mentionOptions={mentionOptions}
          markdownGitHubRepo={thread.markdownGitHubRepo}
          onSave={saveBody}
        />

        {!detailsLoaded ? (
          loading ? (
            <ReviewLoading section="comments" />
          ) : null
        ) : item.type === 'issue' ? (
          <IssueActivity
            comments={comments}
            timelineItems={details?.timelineItems ?? []}
            thread={thread}
          />
        ) : (
          <PullRequestComments comments={comments} thread={thread} />
        )}

        {detailsLoaded && canUseRepoMutationContext && (
          <GHCommentComposer
            className="mt-1"
            repoPath={repoPath ?? ''}
            repoId={repoId}
            sourceContext={sourceContext}
            issueNumber={item.number}
            itemType={item.type}
            richEditor={richEditor}
            prRepo={prRepo}
            mentionOptions={mentionOptions}
            onCommentAdded={onCommentAdded}
          />
        )}
      </div>

      {sidebar}
    </div>
  )
}
