import type { MountAdapter } from '../recording-scenario'
import type { operationModuleLoader } from '../operation-module-loader'
import { mountFixture } from '../recorder-fixture-shape'
import { mountModelHook } from '../model-hook-mount'
import { githubDetailPayload, GITHUB_PR_ITEM, GITHUB_ISSUE_ITEM } from '../task-item-fixtures'
import { projectBoardFixture, PR_ROW } from '../project-board-fixtures'

const RECORDED_PR_HEAD = 'a1b2c3d4e5a1b2c3d4e5a1b2c3d4e5a1b2c3d4e5'

/** A board row's files and merge, plus the open/close toggle the same hook exposes. */
export function taskProjectRowMergeMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  const load = <T>(file: string): T => modules.load<T>(`mobile/src/tasks/${file}`)
  const boardFixture = {
    ...projectBoardFixture(),
    projectRowDetail: { ...githubDetailPayload(), headSha: RECORDED_PR_HEAD }
  }
  const rowFilesMerge: MountAdapter = (context) => {
    const useActions = load<
      typeof import('../../../tasks/use-mobile-tasks-project-file-merge-actions')
    >('use-mobile-tasks-project-file-merge-actions.tsx').useMobileTasksProjectFileMergeActions
    return mountModelHook(context, {
      useHook: (model) => useActions(model),
      fixture: {
        ...boardFixture,
        projectRowItem: PR_ROW,
        expandedPrFilePath: null,
        loadTasks: async () => {},
        mutatingStatus: false,
        tasksSupportState: {
          kind: 'supported',
          client: context.client,
          githubMergeHeadFencing: true
        },
        prFileCommentDrafts: { 'src/index.ts:12': 'a review comment' },
        prFileContents: {},
        prFileLoadingPath: null,
        actionItem: null,
        error: ''
      },
      actions: ({ actions }) => ({
        expand: () =>
          actions().toggleProjectGitHubFileExpansion(
            mountFixture(PR_ROW),
            mountFixture({
              path: 'src/index.ts',
              status: 'modified'
            })
          ),
        'file-comment': () =>
          actions().addProjectGitHubFileReviewComment(
            mountFixture(PR_ROW),
            mountFixture({ path: 'src/index.ts', status: 'modified' }),
            12
          ),
        merge: () =>
          actions().mergeProjectGitHubPullRequest(mountFixture(PR_ROW), 'squash', RECORDED_PR_HEAD),
        // The same hook also owns the item screen's open/close toggle, whose method is a local
        // two-literal ternary over the item type rather than a project-board call.
        'issue-state': () => actions().toggleGitHubStatus(mountFixture(GITHUB_ISSUE_ITEM)),
        'pr-state': () => actions().toggleGitHubStatus(mountFixture(GITHUB_PR_ITEM))
      }),
      state: (model) => ({
        row: model.projectRowItem,
        contents: model.prFileContents,
        error: model.projectRowDetailError,
        mutating: model.projectMutating
      })
    })
  }
  return {
    'tasks.project-row-files-merge': rowFilesMerge
  }
}
