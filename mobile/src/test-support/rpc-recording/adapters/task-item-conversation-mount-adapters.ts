import type { MountAdapter } from '../recording-scenario'
import type { operationModuleLoader } from '../operation-module-loader'
import { mountFixture } from '../recorder-fixture-shape'
import { mountModelHook } from '../model-hook-mount'
import {
  REVIEW_COMMENT,
  ISSUE_COMMENT,
  githubDetailPayload,
  gitlabDetailPayload,
  GITHUB_PR_ITEM,
  GITHUB_ISSUE_ITEM,
  GITLAB_ISSUE_ITEM,
  GITLAB_MR_ITEM,
  LINEAR_ITEM
} from '../task-item-fixtures'

const RECORDED_PR_HEAD = 'a'.repeat(40)

/** Comments, review replies and merge on a task item. */
export function taskItemConversationMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  const load = <T>(file: string): T => modules.load<T>(`mobile/src/tasks/${file}`)
  function commentReview(item: Record<string, unknown>, payload: Record<string, unknown>) {
    return (context: Parameters<MountAdapter>[0]) =>
      mountModelHook(context, {
        useHook: (model) =>
          load<typeof import('../../../tasks/use-mobile-tasks-hosted-comment-review-actions')>(
            'use-mobile-tasks-hosted-comment-review-actions.tsx'
          ).useMobileTasksHostedCommentReviewActions(model),
        fixture: {
          copiedLinkResetTimerRef: { current: null },
          detailPayload: payload,
          itemCommentDraft: 'a comment',
          itemReviewersDraft: 'octocat',
          mutatingStatus: false,
          actionItem: item,
          items: [item],
          copiedLinkKey: null,
          error: ''
        },
        actions: ({ actions }) => ({
          comment: () => actions().addHostedItemComment(mountFixture(item)),
          reviewers: () => actions().requestGitHubReviewers(mountFixture(item)),
          checks: () => actions().refreshGitHubChecks(mountFixture(item))
        }),
        state: (model) => ({
          payload: model.detailPayload,
          item: model.actionItem,
          error: model.error,
          mutating: model.mutatingStatus,
          draft: model.itemCommentDraft
        })
      })
  }
  function replyMerge(item: Record<string, unknown>) {
    return (context: Parameters<MountAdapter>[0]) =>
      mountModelHook(context, {
        useHook: (model) =>
          load<typeof import('../../../tasks/use-mobile-tasks-github-reply-merge-actions')>(
            'use-mobile-tasks-github-reply-merge-actions.tsx'
          ).useMobileTasksGithubReplyMergeActions(model),
        fixture: {
          itemReplyDrafts: { '501': 'a reply', 'comment-2': 'a reply' },
          loadTasks: async () => {},
          mutatingStatus: false,
          taskUiReady: true,
          actionItem: item,
          items: [item],
          detailPayload:
            item.provider === 'github'
              ? { ...githubDetailPayload(), headSha: RECORDED_PR_HEAD }
              : gitlabDetailPayload(),
          tasksSupportState: {
            kind: 'supported',
            client: context.client,
            githubMergeHeadFencing: true
          },
          error: ''
        },
        actions: ({ actions }) => ({
          'review-reply': () =>
            actions().replyToGitHubComment(mountFixture(item), mountFixture(REVIEW_COMMENT)),
          'issue-reply': () =>
            actions().replyToGitHubComment(mountFixture(item), mountFixture(ISSUE_COMMENT)),
          merge: () => actions().mergeHostedReview(mountFixture(item), 'squash', RECORDED_PR_HEAD),
          'linear-status': () =>
            actions().setLinearStatus(
              mountFixture(LINEAR_ITEM),
              mountFixture({
                id: 'state-2',
                name: 'Done',
                type: 'completed',
                color: '#00ff00'
              })
            )
        }),
        state: (model) => ({
          payload: model.detailPayload,
          item: model.actionItem,
          items: model.items,
          error: model.error,
          mutating: model.mutatingStatus
        })
      })
  }
  return {
    'tasks.item-comment-github': commentReview(GITHUB_ISSUE_ITEM, githubDetailPayload()),
    'tasks.item-review-github': commentReview(GITHUB_PR_ITEM, githubDetailPayload()),
    'tasks.item-comment-gitlab': commentReview(GITLAB_ISSUE_ITEM, gitlabDetailPayload()),
    'tasks.item-comment-gitlab-mr': commentReview(GITLAB_MR_ITEM, gitlabDetailPayload()),
    'tasks.item-reply-merge-github': replyMerge(GITHUB_PR_ITEM),
    'tasks.item-merge-gitlab': replyMerge(GITLAB_MR_ITEM)
  }
}
