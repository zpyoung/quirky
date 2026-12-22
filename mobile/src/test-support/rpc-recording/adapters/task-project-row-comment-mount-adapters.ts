import type { MountAdapter } from '../recording-scenario'
import type { operationModuleLoader } from '../operation-module-loader'
import { mountFixture } from '../recorder-fixture-shape'
import { mountModelHook } from '../model-hook-mount'
import { REVIEW_COMMENT, ISSUE_COMMENT } from '../task-item-fixtures'
import { projectBoardFixture, ISSUE_ROW, PR_ROW } from '../project-board-fixtures'

/** Review threads and comments on a board row. */
export function taskProjectRowCommentMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  const load = <T>(file: string): T => modules.load<T>(`mobile/src/tasks/${file}`)
  const boardFixture = projectBoardFixture()
  const rowThreads: MountAdapter = (context) => {
    const useActions = load<
      typeof import('../../../tasks/use-mobile-tasks-project-thread-reply-actions')
    >('use-mobile-tasks-project-thread-reply-actions.tsx').useMobileTasksProjectThreadReplyActions
    return mountModelHook(context, {
      useHook: (model) => useActions(model),
      fixture: {
        ...boardFixture,
        projectRowItem: PR_ROW,
        itemReplyDrafts: { '501': 'a reply', 'comment-2': 'a reply' },
        projectEditingCommentId: null,
        projectEditingCommentDraft: ''
      },
      actions: ({ actions }) => ({
        'delete-comment': () =>
          actions().deleteProjectRowComment(
            mountFixture(PR_ROW),
            mountFixture({ ...REVIEW_COMMENT })
          ),
        thread: () =>
          actions().toggleProjectGitHubReviewThread(
            mountFixture(PR_ROW),
            mountFixture(REVIEW_COMMENT)
          ),
        'review-reply': () =>
          actions().replyToProjectGitHubComment(mountFixture(PR_ROW), mountFixture(REVIEW_COMMENT)),
        'issue-reply': () =>
          actions().replyToProjectGitHubComment(mountFixture(PR_ROW), mountFixture(ISSUE_COMMENT))
      }),
      state: (model) => ({
        detail: model.projectRowDetail,
        error: model.projectRowDetailError,
        mutating: model.projectMutating
      })
    })
  }
  function rowComments(row: Record<string, unknown>) {
    return (context: Parameters<MountAdapter>[0]) =>
      mountModelHook(context, {
        useHook: (model) =>
          load<typeof import('../../../tasks/use-mobile-tasks-project-workspace-comment-actions')>(
            'use-mobile-tasks-project-workspace-comment-actions.tsx'
          ).useMobileTasksProjectWorkspaceCommentActions(model),
        fixture: {
          ...boardFixture,
          projectRowItem: row,
          openWorkspaceCreate: () => {},
          projectCommentDraft: 'a project comment',
          projectEditingCommentDraft: 'an edited comment',
          projectEditingCommentId: '501',
          tasksSupported: true,
          error: '',
          projectRepoNotInQuirky: null
        },
        actions: ({ actions }) => ({
          'update-item': () =>
            actions().mutateProjectRowIssueOrPr(mountFixture(row), { title: 'Renamed' }),
          'add-comment': () => actions().addProjectRowComment(mountFixture(row)),
          'update-comment': () =>
            actions().updateProjectRowComment(mountFixture(row), mountFixture(REVIEW_COMMENT))
        }),
        state: (model) => ({
          row: model.projectRowItem,
          detail: model.projectRowDetail,
          error: model.projectRowDetailError,
          mutating: model.projectMutating
        })
      })
  }
  return {
    'tasks.project-row-threads': rowThreads,
    'tasks.project-row-comments-issue': rowComments(ISSUE_ROW),
    'tasks.project-row-comments-pr': rowComments(PR_ROW)
  }
}
