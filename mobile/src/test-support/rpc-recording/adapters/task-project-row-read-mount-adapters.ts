import type { MountAdapter } from '../recording-scenario'
import type { operationModuleLoader } from '../operation-module-loader'
import { mountModelHook } from '../model-hook-mount'
import { projectBoardFixture, PROJECT_HOST } from '../project-board-fixtures'

/** One board row's details and metadata pickers. */
export function taskProjectRowReadMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  const load = <T>(file: string): T => modules.load<T>(`mobile/src/tasks/${file}`)
  const boardFixture = projectBoardFixture()
  const rowDetail: MountAdapter = (context) => {
    const useLoading = load<
      typeof import('../../../tasks/use-mobile-tasks-project-detail-loading')
    >('use-mobile-tasks-project-detail-loading.tsx').useMobileTasksProjectDetailLoading
    return mountModelHook(context, {
      useHook: (model) => useLoading(model),
      fixture: {
        ...boardFixture,
        projectRowDetail: null,
        tasksSupported: true,
        projectRowDetailLoading: false,
        projectFieldDrafts: {},
        projectTitleDraft: '',
        projectBodyDraft: '',
        projectCommentDraft: '',
        projectEditingCommentId: null,
        projectEditingCommentDraft: '',
        projectReviewersDraft: '',
        expandedPrFilePath: null,
        prFileCommentDrafts: {},
        prFileContents: {},
        prFileLoadingPath: null
      },
      actions: () => ({}),
      state: (model) => ({
        detail: model.projectRowDetail,
        loading: model.projectRowDetailLoading,
        error: model.projectRowDetailError
      })
    })
  }
  const rowMetadataLoad: MountAdapter = (context) => {
    const useLoading = load<
      typeof import('../../../tasks/use-mobile-tasks-project-metadata-loading')
    >('use-mobile-tasks-project-metadata-loading.tsx').useMobileTasksProjectMetadataLoading
    return mountModelHook(context, {
      useHook: (model) => useLoading(model),
      fixture: {
        activeGitHubProjectHost: PROJECT_HOST,
        projectIssueTypeRepository: 'owner/repo',
        projectMetadataRepository: 'owner/repo',
        projectMetadataSeedLogins: 'octocat',
        tasksSupported: true,
        projectAvailableLabels: [],
        projectLabelsLoading: false,
        projectLabelsError: '',
        projectAssignableUsers: [],
        projectAssignableUsersLoading: false,
        projectAssignableUsersError: '',
        projectIssueTypes: [],
        projectIssueTypesLoading: false,
        projectIssueTypesError: ''
      },
      actions: () => ({}),
      state: (model) => ({
        labels: model.projectAvailableLabels,
        labelsError: model.projectLabelsError,
        users: model.projectAssignableUsers,
        usersError: model.projectAssignableUsersError,
        types: model.projectIssueTypes,
        typesError: model.projectIssueTypesError
      })
    })
  }
  return {
    'tasks.project-row-detail': rowDetail,
    'tasks.project-row-metadata-load': rowMetadataLoad
  }
}
