import type { MountAdapter } from '../recording-scenario'
import type { operationModuleLoader } from '../operation-module-loader'
import { mountFixture } from '../recorder-fixture-shape'
import { mountModelHook } from '../model-hook-mount'
import {
  githubDetailPayload,
  gitlabDetailPayload,
  GITHUB_PR_ITEM,
  GITLAB_ISSUE_ITEM,
  GITLAB_MR_ITEM,
  LINEAR_ITEM
} from '../task-item-fixtures'

function linearDetailPayload(): Record<string, unknown> {
  return {
    provider: 'linear',
    description: 'description',
    comments: [],
    labels: [],
    assignee: undefined,
    project: null,
    children: []
  }
}

/** Each arm needs the item shape that selects it. */
export function taskItemHostedMetadataMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  const load = <T>(file: string): T => modules.load<T>(`mobile/src/tasks/${file}`)
  function hostedMetadata(item: Record<string, unknown>) {
    return (context: Parameters<MountAdapter>[0]) =>
      mountModelHook(context, {
        useHook: (model) =>
          load<typeof import('../../../tasks/use-mobile-tasks-hosted-metadata-actions')>(
            'use-mobile-tasks-hosted-metadata-actions.tsx'
          ).useMobileTasksHostedMetadataActions(model),
        fixture: {
          detailPayload: item.provider === 'github' ? githubDetailPayload() : gitlabDetailPayload(),
          loadTasks: async () => {},
          mutatingStatus: false,
          actionItem: item,
          items: [item],
          error: ''
        },
        actions: ({ actions }) => ({
          'update-pr': () =>
            actions().updateGitHubPullRequestMetadata(mountFixture(GITHUB_PR_ITEM), {
              title: 'Renamed',
              body: 'new body'
            }),
          'update-gitlab': () =>
            actions().updateGitLabIssueMetadata(mountFixture(item), {
              title: 'Renamed',
              addLabels: ['triage']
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
  const linearItem: MountAdapter = (context) => {
    const useActions = load<typeof import('../../../tasks/use-mobile-tasks-linear-item-actions')>(
      'use-mobile-tasks-linear-item-actions.tsx'
    ).useMobileTasksLinearItemActions
    return mountModelHook(context, {
      useHook: (model) => useActions(model),
      fixture: {
        linearCommentDraft: 'a linear comment',
        linearSubIssueTitle: 'A sub-issue',
        mutatingStatus: false,
        actionItem: LINEAR_ITEM,
        detailPayload: linearDetailPayload(),
        error: ''
      },
      actions: ({ actions }) => ({
        comment: () => actions().addLinearComment(mountFixture(LINEAR_ITEM)),
        'sub-issue-open': () =>
          actions().openLinearSubIssue(
            mountFixture({ id: 'issue-2', identifier: 'ENG-2' }),
            'linear-workspace'
          ),
        'sub-issue-create': () => actions().createLinearSubIssue(mountFixture(LINEAR_ITEM))
      }),
      state: (model) => ({
        payload: model.detailPayload,
        item: model.actionItem,
        error: model.error,
        mutating: model.mutatingStatus
      })
    })
  }
  return {
    'tasks.item-metadata-github': hostedMetadata(GITHUB_PR_ITEM),
    'tasks.item-metadata-gitlab': hostedMetadata(GITLAB_ISSUE_ITEM),
    'tasks.item-metadata-gitlab-mr': hostedMetadata(GITLAB_MR_ITEM),
    'tasks.linear-item-actions': linearItem
  }
}
