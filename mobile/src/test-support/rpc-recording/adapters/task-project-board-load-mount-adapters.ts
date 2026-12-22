import type { MountAdapter } from '../recording-scenario'
import type { operationModuleLoader } from '../operation-module-loader'
import { mountFixture } from '../recorder-fixture-shape'
import { mountModelHook } from '../model-hook-mount'
import { projectBoardFixture, PROJECT_HOST, PROJECT_REPO } from '../project-board-fixtures'

/** `github.project.*` replies carry an `{ok, error}` envelope inside an accepted result. */
export function taskProjectBoardLoadMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  const load = <T>(file: string): T => modules.load<T>(`mobile/src/tasks/${file}`)
  const boardFixture = projectBoardFixture()
  const boardLoad: MountAdapter = (context) => {
    const useActions = load<
      typeof import('../../../tasks/use-mobile-tasks-project-loading-actions')
    >('use-mobile-tasks-project-loading-actions.tsx').useMobileTasksProjectLoadingActions
    return mountModelHook(context, {
      useHook: (model) => useActions(model),
      fixture: {
        activeGitHubProject: {
          owner: 'owner',
          ownerType: 'organization',
          number: 3,
          host: PROJECT_HOST
        },
        activeGitHubProjectHost: PROJECT_HOST,
        activeGitHubProjectViewId: 'view-1',
        connState: 'connected',
        githubProjectPasteInput: 'https://github.com/orgs/owner/projects/3',
        githubProjectSettings: { recent: [], lastViewByProject: {}, activeProject: null },
        loadTasks: async () => {},
        persistGitHubProjectSettings: () => {},
        repoListReload: async () => [PROJECT_REPO],
        taskStateHydrated: true,
        tasksSupported: true,
        githubProjects: [],
        githubProjectViews: [],
        githubProjectTable: null,
        githubProjectError: '',
        githubProjectLoading: false,
        githubProjectPartialFailures: [],
        githubProjectPasteBusy: false,
        githubProjectPasteError: '',
        githubProjectSearch: '',
        appliedGithubProjectSearch: undefined,
        pendingGitHubProjectViewSelection: null,
        showGitHubProjectPicker: true,
        showGitHubProjectViewPicker: false
      },
      actions: ({ actions }) => ({
        projects: () => actions().loadGitHubProjects(),
        views: () =>
          actions().loadGitHubProjectViews(
            mountFixture({
              owner: 'owner',
              ownerType: 'organization',
              number: 3,
              host: PROJECT_HOST
            })
          ),
        table: () => actions().loadGitHubProjectTable(),
        paste: () => actions().resolveGitHubProjectFromInput()
      }),
      state: (model) => ({
        projects: model.githubProjects,
        views: model.githubProjectViews,
        table: model.githubProjectTable,
        error: model.githubProjectError,
        pasteError: model.githubProjectPasteError,
        loading: model.githubProjectLoading
      })
    })
  }
  const repoSlugs: MountAdapter = (context) => {
    const useResolution = load<
      typeof import('../../../tasks/use-mobile-tasks-project-repository-resolution')
    >(
      'use-mobile-tasks-project-repository-resolution.tsx'
    ).useMobileTasksProjectRepositoryResolution
    return mountModelHook(context, {
      useHook: (model) => useResolution(model),
      fixture: {
        ...boardFixture,
        actionItem: null,
        activeGitHubProject: {
          owner: 'owner',
          ownerType: 'organization',
          number: 3,
          host: PROJECT_HOST
        },
        connState: 'connected',
        detailPayload: null,
        githubMode: 'project',
        githubProjectSettings: { recent: [], lastViewByProject: {}, activeProject: null },
        githubProjectViews: [],
        githubRepoSlugCache: {},
        hostedRepos: [PROJECT_REPO],
        itemAssignableUsers: [],
        projectAssignableUsers: [],
        provider: 'github',
        taskStateHydrated: true,
        tasksSupported: true
      },
      actions: () => ({}),
      state: (model) => ({ cache: model.githubRepoSlugCache })
    })
  }
  return {
    'tasks.project-repo-slugs': repoSlugs,
    'tasks.project-board-load': boardLoad
  }
}
