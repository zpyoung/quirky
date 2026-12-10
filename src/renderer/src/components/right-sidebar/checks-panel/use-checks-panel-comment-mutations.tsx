import { useCallback } from 'react'
import { toast } from 'sonner'
import { mergePRCommentIntoList } from '@/store/github/pr-comment-cache'
import { githubProjectHost } from '../../../../../shared/github/project-identity'
import { setReactionOnSubject, restoreReactionOnSubject } from '@/lib/pr-comment-reactions'
import { buildPRCommentConversationReplyBody } from '../pr-comment-fixing-reply-body'
import {
  attachPRReviewReplyParent,
  canPostPRReviewThreadReply,
  resolvePRReviewReplyThreadId
} from '../pr-comments-ai-launch-ack'
import type { ChecksPanelControllerState } from './use-checks-panel-controller-state'
import type { ChecksPanelCommentResolutionState } from './use-checks-panel-comment-resolution'
import type { ChecksPanelComposerState } from './use-checks-panel-composer-state'
import type { ChecksPanelContextState } from './use-checks-panel-context-state'
import { checksPanelAsyncResultKey } from '../checks-panel-async-result-key'
import { isMutablePRConversationComment } from './comment-controls'
import type { GitHubReactionContent, PRComment } from '../../../../../shared/github/comment-types'
import { translate } from '@/i18n/i18n'
import { gitHubSlugApiForWorkspace, type GitHubSlugApi } from '@/runtime/github-slug-owner-api'

type ChecksPanelCommentMutationsInput = Pick<
  ChecksPanelControllerState,
  | 'addPRConversationComment'
  | 'activeWorktree'
  | 'addPRReviewCommentReply'
  | 'branch'
  | 'commentsRef'
  | 'confirm'
  | 'repo'
  | 'setComments'
  | 'setPRCommentReaction'
> &
  Pick<ChecksPanelCommentResolutionState, 'commentsDisabledReason'> &
  Pick<ChecksPanelComposerState, 'isCurrentAsyncResult'> &
  Pick<ChecksPanelContextState, 'pr' | 'prCacheKey' | 'prNumber'>

export function useChecksPanelCommentMutations(model: ChecksPanelCommentMutationsInput) {
  const {
    activeWorktree,
    addPRConversationComment,
    addPRReviewCommentReply,
    branch,
    commentsDisabledReason,
    commentsRef,
    confirm,
    isCurrentAsyncResult,
    pr,
    prCacheKey,
    prNumber,
    repo,
    setComments,
    setPRCommentReaction
  } = model
  const handleAddPRComment = useCallback(
    async (body: string) => {
      if (!repo || !prNumber || !pr?.prRepo) {
        return { ok: false as const, error: commentsDisabledReason ?? 'Commenting unavailable.' }
      }
      const requestKey = checksPanelAsyncResultKey(
        prCacheKey,
        branch,
        prNumber,
        pr.prRepo,
        pr.headSha
      )
      const result = await addPRConversationComment(repo.path, prNumber, body, {
        repoId: repo.id,
        prRepo: pr.prRepo
      })
      if (!isCurrentAsyncResult(requestKey)) {
        return result.ok ? { ok: true as const } : result
      }
      if (!result.ok) {
        toast.error(result.error)
        return result
      }
      setComments((prev) => mergePRCommentIntoList(prev, result.comment))
      return { ok: true as const }
    },
    [
      addPRConversationComment,
      branch,
      commentsDisabledReason,
      isCurrentAsyncResult,
      pr,
      prCacheKey,
      prNumber,
      repo,
      setComments
    ]
  )

  const handleEditComment = useCallback(
    async (comment: PRComment, body: string): Promise<boolean> => {
      if (!repo || !pr?.prRepo || !isMutablePRConversationComment(comment)) {
        return false
      }
      const requestKey = checksPanelAsyncResultKey(
        prCacheKey,
        branch,
        prNumber,
        pr.prRepo,
        pr.headSha
      )
      let result: Awaited<ReturnType<GitHubSlugApi['updateIssueCommentBySlug']>>
      try {
        result = await gitHubSlugApiForWorkspace(repo, activeWorktree).updateIssueCommentBySlug({
          owner: pr.prRepo.owner,
          repo: pr.prRepo.repo,
          host: githubProjectHost(pr.prRepo.host),
          commentId: comment.id,
          body
        })
      } catch (error) {
        if (isCurrentAsyncResult(requestKey)) {
          toast.error(error instanceof Error ? error.message : String(error))
        }
        return false
      }
      if (!isCurrentAsyncResult(requestKey)) {
        return result.ok
      }
      if (!result.ok) {
        toast.error(result.error.message)
        return false
      }
      setComments((prev) =>
        prev.map((entry) => (entry.id === comment.id ? { ...entry, body } : entry))
      )
      return true
    },
    [activeWorktree, branch, isCurrentAsyncResult, pr, prCacheKey, prNumber, repo, setComments]
  )

  const handleDeleteComment = useCallback(
    async (comment: PRComment): Promise<void> => {
      if (!repo || !pr?.prRepo || !isMutablePRConversationComment(comment)) {
        return
      }
      const requestKey = checksPanelAsyncResultKey(
        prCacheKey,
        branch,
        prNumber,
        pr.prRepo,
        pr.headSha
      )
      const confirmed = await confirm({
        title: translate('auto.components.right.sidebar.ChecksPanel.ea9b649ce3', 'Delete comment?'),
        description: translate(
          'auto.components.right.sidebar.ChecksPanel.3b203c62f8',
          'This will permanently remove the comment from the PR.'
        ),
        confirmLabel: translate('auto.components.right.sidebar.ChecksPanel.786e3c143f', 'Delete'),
        confirmVariant: 'destructive'
      })
      if (!confirmed) {
        return
      }
      let result: Awaited<ReturnType<GitHubSlugApi['deleteIssueCommentBySlug']>>
      try {
        result = await gitHubSlugApiForWorkspace(repo, activeWorktree).deleteIssueCommentBySlug({
          owner: pr.prRepo.owner,
          repo: pr.prRepo.repo,
          host: githubProjectHost(pr.prRepo.host),
          commentId: comment.id
        })
      } catch (error) {
        if (isCurrentAsyncResult(requestKey)) {
          toast.error(error instanceof Error ? error.message : String(error))
        }
        return
      }
      // A result that lands after the panel moved on must not touch the new list.
      if (!isCurrentAsyncResult(requestKey)) {
        return
      }
      if (!result.ok) {
        toast.error(result.error.message)
        return
      }
      setComments((prev) => prev.filter((entry) => entry.id !== comment.id))
    },
    [
      activeWorktree,
      branch,
      confirm,
      isCurrentAsyncResult,
      pr,
      prCacheKey,
      prNumber,
      repo,
      setComments
    ]
  )

  const handleSetReaction = useCallback(
    async (
      comment: PRComment,
      content: GitHubReactionContent,
      reacted: boolean
    ): Promise<boolean> => {
      const reactionSubjectId = comment.reactionSubjectId
      if (!repo || !prNumber || !pr?.prRepo || !reactionSubjectId) {
        return false
      }
      const requestKey = checksPanelAsyncResultKey(
        prCacheKey,
        branch,
        prNumber,
        pr.prRepo,
        pr.headSha
      )
      const previousReaction = comment.reactions?.find((reaction) => reaction.content === content)
      setComments((current) => setReactionOnSubject(current, reactionSubjectId, content, reacted))
      const ok = await setPRCommentReaction(
        repo.path,
        prNumber,
        reactionSubjectId,
        content,
        reacted,
        { repoId: repo.id, prRepo: pr.prRepo }
      )
      if (!isCurrentAsyncResult(requestKey) || ok) {
        return ok
      }
      setComments((current) =>
        restoreReactionOnSubject(current, reactionSubjectId, content, previousReaction)
      )
      toast.error(
        translate(
          'auto.components.right.sidebar.ChecksPanel.updateReactionFailed',
          'Failed to update reaction.'
        )
      )
      return false
    },
    [
      branch,
      isCurrentAsyncResult,
      pr,
      prCacheKey,
      prNumber,
      repo,
      setPRCommentReaction,
      setComments
    ]
  )

  const handleReplyToComment = useCallback(
    async (comment: PRComment, body: string, options: { notifyOnFailure?: boolean } = {}) => {
      const notifyOnFailure = options.notifyOnFailure !== false
      if (!repo || !prNumber || !pr?.prRepo) {
        return { ok: false as const, error: commentsDisabledReason ?? 'Commenting unavailable.' }
      }
      const requestKey = checksPanelAsyncResultKey(
        prCacheKey,
        branch,
        prNumber,
        pr.prRepo,
        pr.headSha
      )
      // Why: review-thread replies nest under the parent on GitHub; conversation
      // comments are top-level only. Prefer thread replies whenever path/threadId/url
      // indicate a review comment.
      const parentThreadId =
        resolvePRReviewReplyThreadId({
          parent: comment,
          existingComments: commentsRef.current
        }) ?? comment.threadId
      const result = canPostPRReviewThreadReply(comment)
        ? await addPRReviewCommentReply(repo.path, prNumber, comment.id, body, {
            repoId: repo.id,
            prRepo: pr.prRepo,
            threadId: parentThreadId,
            path: comment.path,
            line: comment.line
          })
        : await addPRConversationComment(
            repo.path,
            prNumber,
            buildPRCommentConversationReplyBody(comment.author, body),
            {
              repoId: repo.id,
              prRepo: pr.prRepo
            }
          )
      if (!isCurrentAsyncResult(requestKey)) {
        return result.ok ? { ok: true as const } : result
      }
      if (!result.ok) {
        if (notifyOnFailure) {
          toast.error(result.error)
        }
        return result
      }
      // Why: keep review replies under the parent thread in the sidebar even when the
      // host payload omits threadId/path (conversation posts stay standalone).
      const mergedComment = canPostPRReviewThreadReply(comment)
        ? attachPRReviewReplyParent(result.comment, {
            ...comment,
            threadId: parentThreadId
          })
        : result.comment
      setComments((prev) => mergePRCommentIntoList(prev, mergedComment))
      return { ok: true as const }
    },
    [
      addPRConversationComment,
      addPRReviewCommentReply,
      branch,
      commentsDisabledReason,
      isCurrentAsyncResult,
      pr,
      prCacheKey,
      prNumber,
      repo,
      setComments,
      commentsRef
    ]
  )
  return {
    handleAddPRComment,
    handleEditComment,
    handleDeleteComment,
    handleSetReaction,
    handleReplyToComment
  }
}

export type ChecksPanelCommentMutationState = ReturnType<typeof useChecksPanelCommentMutations>
