import type { MountAdapter } from '../recording-scenario'
import type { operationModuleLoader } from '../operation-module-loader'
import { mountFixture } from '../recorder-fixture-shape'
import { mountModelHook } from '../model-hook-mount'
import {
  REVIEW_COMMENT,
  DETAIL_FILE,
  githubDetailPayload,
  gitlabDetailPayload,
  GITHUB_PR_ITEM,
  GITHUB_ISSUE_ITEM,
  GITLAB_ISSUE_ITEM,
  GITLAB_MR_ITEM
} from '../task-item-fixtures'

/** A pull request's checks and files, and hosted open/closed status. */
export function taskItemChecksStatusMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  const load = <T>(file: string): T => modules.load<T>(`mobile/src/tasks/${file}`)
  const checkFiles: MountAdapter = (context) => {
    const useActions = load<
      typeof import('../../../tasks/use-mobile-tasks-github-check-file-actions')
    >('use-mobile-tasks-github-check-file-actions.tsx').useMobileTasksGithubCheckFileActions
    return mountModelHook(context, {
      useHook: (model) => useActions(model),
      fixture: {
        detailPayload: githubDetailPayload(),
        expandedPrFilePath: null,
        mutatingStatus: false,
        prFileCommentDrafts: { 'src/index.ts:12': 'a review comment' },
        prFileContents: {},
        detailRefreshSeq: 0,
        error: ''
      },
      actions: ({ actions }) => ({
        rerun: () => actions().rerunGitHubChecks(mountFixture(GITHUB_PR_ITEM), true),
        viewed: () =>
          actions().toggleGitHubFileViewed(mountFixture(GITHUB_PR_ITEM), mountFixture(DETAIL_FILE)),
        thread: () =>
          actions().toggleGitHubReviewThread(
            mountFixture(GITHUB_PR_ITEM),
            mountFixture(REVIEW_COMMENT)
          ),
        expand: () =>
          actions().toggleGitHubFileExpansion(
            mountFixture(GITHUB_PR_ITEM),
            mountFixture(DETAIL_FILE)
          ),
        'file-comment': () =>
          actions().addGitHubFileReviewComment(
            mountFixture(GITHUB_PR_ITEM),
            mountFixture(DETAIL_FILE),
            12
          )
      }),
      state: (model) => ({
        payload: model.detailPayload,
        contents: model.prFileContents,
        drafts: model.prFileCommentDrafts,
        refreshSeq: model.detailRefreshSeq,
        error: model.error,
        mutating: model.mutatingStatus
      })
    })
  }
  function hostedStatus(item: Record<string, unknown>) {
    return (context: Parameters<MountAdapter>[0]) =>
      mountModelHook(context, {
        useHook: (model) =>
          load<typeof import('../../../tasks/use-mobile-tasks-gitlab-github-status-actions')>(
            'use-mobile-tasks-gitlab-github-status-actions.tsx'
          ).useMobileTasksGitlabGithubStatusActions(model),
        fixture: {
          detailPayload: item.provider === 'github' ? githubDetailPayload() : gitlabDetailPayload(),
          loadTasks: async () => {},
          mutatingStatus: false,
          actionItem: item,
          items: [item],
          error: ''
        },
        actions: ({ actions }) => ({
          'gitlab-status': () => actions().toggleGitLabStatus(mountFixture(item)),
          'github-metadata': () =>
            actions().updateGitHubIssueMetadata(mountFixture(GITHUB_ISSUE_ITEM), {
              title: 'Renamed',
              addLabels: ['triage'],
              removeLabels: ['bug']
            })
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
    'tasks.item-checks-files-github': checkFiles,
    'tasks.item-status-gitlab': hostedStatus(GITLAB_ISSUE_ITEM),
    'tasks.item-status-gitlab-mr': hostedStatus(GITLAB_MR_ITEM)
  }
}
