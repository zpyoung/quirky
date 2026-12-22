import type { MountAdapter } from '../recording-scenario'
import type { operationModuleLoader } from '../operation-module-loader'
import { mountFixture } from '../recorder-fixture-shape'
import { mountModelHook } from '../model-hook-mount'
import { projectBoardFixture, ISSUE_ROW, PR_ROW, PROJECT_TABLE } from '../project-board-fixtures'

/** The option must exist for the optimistic value to carry its name and colour. */
const SINGLE_SELECT_STATUS_FIELD = {
  kind: 'single-select',
  id: 'field-1',
  name: 'Status',
  dataType: 'SINGLE_SELECT',
  options: [{ id: 'option-1', name: 'In progress', color: 'YELLOW' }]
} as const

/** A board row's field values and its pull request's checks and reviews. */
export function taskProjectRowFieldMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  const load = <T>(file: string): T => modules.load<T>(`mobile/src/tasks/${file}`)
  const boardFixture = {
    ...projectBoardFixture(),
    githubProjectTable: { ...PROJECT_TABLE, fields: [SINGLE_SELECT_STATUS_FIELD] }
  }
  const rowFields: MountAdapter = (context) => {
    const useActions = load<
      typeof import('../../../tasks/use-mobile-tasks-project-metadata-actions')
    >('use-mobile-tasks-project-metadata-actions.tsx').useMobileTasksProjectMetadataActions
    return mountModelHook(context, {
      useHook: (model) => useActions(model),
      fixture: { ...boardFixture, projectFieldDrafts: {} },
      actions: ({ actions }) => ({
        'set-field': () =>
          actions().mutateProjectRowField(
            mountFixture(ISSUE_ROW),
            mountFixture(SINGLE_SELECT_STATUS_FIELD),
            mountFixture({ kind: 'single-select', optionId: 'option-1' })
          ),
        'clear-field': () =>
          actions().mutateProjectRowField(
            mountFixture(ISSUE_ROW),
            mountFixture(SINGLE_SELECT_STATUS_FIELD),
            null
          ),
        'issue-type': () =>
          actions().mutateProjectRowIssueType(
            mountFixture(ISSUE_ROW),
            mountFixture({ id: 'type-1', name: 'Bug', color: 'RED', description: null })
          )
      }),
      state: (model) => ({
        row: model.projectRowItem,
        table: model.githubProjectTable,
        error: model.projectRowDetailError,
        mutating: model.projectMutating
      })
    })
  }
  const rowReviewChecks: MountAdapter = (context) => {
    const useActions = load<
      typeof import('../../../tasks/use-mobile-tasks-project-review-check-actions')
    >('use-mobile-tasks-project-review-check-actions.tsx').useMobileTasksProjectReviewCheckActions
    return mountModelHook(context, {
      useHook: (model) => useActions(model),
      fixture: { ...boardFixture, projectRowItem: PR_ROW, projectReviewersDraft: 'octocat' },
      actions: ({ actions }) => ({
        reviewers: () => actions().requestProjectGitHubReviewers(mountFixture(PR_ROW)),
        checks: () => actions().refreshProjectGitHubChecks(mountFixture(PR_ROW)),
        rerun: () => actions().rerunProjectGitHubChecks(mountFixture(PR_ROW), true),
        viewed: () =>
          actions().toggleProjectGitHubFileViewed(
            mountFixture(PR_ROW),
            mountFixture({
              path: 'src/index.ts',
              status: 'modified',
              viewerViewedState: 'UNVIEWED'
            })
          )
      }),
      state: (model) => ({
        detail: model.projectRowDetail,
        draft: model.projectReviewersDraft,
        refreshSeq: model.projectRowDetailRefreshSeq,
        error: model.projectRowDetailError,
        mutating: model.projectMutating
      })
    })
  }
  return {
    'tasks.project-row-fields': rowFields,
    'tasks.project-row-review-checks': rowReviewChecks
  }
}
