import type { MountAdapter } from '../recording-scenario'
import type { operationModuleLoader } from '../operation-module-loader'
import { mountFixture } from '../recorder-fixture-shape'
import type { RuntimeHydrationModel } from '../../../tasks/use-mobile-tasks-runtime-hydration'
import { mountModelHook } from '../model-hook-mount'
import { REPO_ID, HOSTED_REPO } from '../task-item-fixtures'

/** The task list screen's loads and the composer's writes. */
export function taskListMountAdapters(
  modules: ReturnType<typeof operationModuleLoader>
): Record<string, MountAdapter> {
  const load = <T>(file: string): T => modules.load<T>(`mobile/src/tasks/${file}`)

  const providerLoad: MountAdapter = (context) => {
    const useActions = load<typeof import('../../../tasks/use-mobile-tasks-provider-load-actions')>(
      'use-mobile-tasks-provider-load-actions.tsx'
    ).useMobileTasksProviderLoadActions
    return mountModelHook(context, {
      useHook: (model) => useActions<RuntimeHydrationModel>(model),
      fixture: {
        appliedQuery: 'bug',
        clientRef: { current: context.client },
        connState: 'connected',
        defaultLinearTeamSelectionRef: { current: null },
        jiraStatusRequestIdRef: { current: 0 },
        githubKind: 'issues',
        taskUiReady: true,
        tasksSupported: true,
        linearConnected: false,
        linearTeams: [],
        linearWorkspaces: [],
        selectedLinearTeamIds: new Set<string>(),
        selectedLinearWorkspaceId: null
      },
      actions: ({ actions }) => ({
        'linear-context': () => actions().loadLinearContext(),
        'persist-teams': () =>
          actions().persistLinearTeamSelection(
            new Set(['team-1']),
            mountFixture([{ id: 'team-1' }, { id: 'team-2' }])
          ),
        // `context.client` because reading `model.client` would need a cast.
        'github-page': () =>
          actions().fetchGitHubItemsPage(context.client, mountFixture([HOSTED_REPO])),
        'github-count': () =>
          actions().countGitHubItemPages(context.client, mountFixture([HOSTED_REPO]))
      }),
      state: (model) => ({
        connected: model.linearConnected,
        teams: model.linearTeams,
        workspaces: model.linearWorkspaces,
        selectedTeams: model.selectedLinearTeamIds,
        workspaceId: model.selectedLinearWorkspaceId
      })
    })
  }

  function taskList(provider: string, extra: Record<string, unknown>) {
    return (context: Parameters<MountAdapter>[0]) =>
      mountModelHook(context, {
        useHook: (model) =>
          load<typeof import('../../../tasks/use-mobile-tasks-task-list-loading')>(
            'use-mobile-tasks-task-list-loading.tsx'
          ).useMobileTasksTaskListLoading(model),
        fixture: {
          hostId: 'host-1',
          appliedQuery: '',
          clientRef: { current: context.client },
          connState: 'connected',
          countGitHubItemPages: async () => 0,
          fetchGitHubItemsPage: async () => ({
            items: [],
            failedCount: 0,
            sourcesByRepoId: {},
            sourceErrors: [],
            sourceFallbacks: []
          }),
          githubMode: 'items',
          gitlabFilter: 'opened',
          gitlabView: 'project',
          jiraConnection: { connected: false, sites: [], selection: null, credentialError: null },
          jiraFilter: 'assigned',
          linearConnected: true,
          linearFilter: 'all',
          linearOrderBy: 'priority',
          loadGenerationRef: { current: 0 },
          provider,
          repoListEnsureLoaded: async () => [HOSTED_REPO],
          resetGitHubItemsState: () => {},
          selectedLinearTeamIds: new Set<string>(),
          selectedLinearWorkspaceId: 'linear-workspace',
          effectiveRepoIds: new Set<string>(),
          serverRepoList: [],
          taskStateHydrated: true,
          tasksSupported: true,
          items: [],
          error: '',
          loading: false,
          refreshing: false,
          ...extra
        },
        actions: ({ actions, model, update }) => ({
          load: () => actions().loadTasks(),
          // Sends nothing: the search arm is only reachable through a rebuilt `loadTasks`.
          'set-query': (args) => {
            model.appliedQuery = String(args.query ?? '')
            return update()
          }
        }),
        state: (model) => ({
          items: model.items,
          error: model.error,
          loading: model.loading,
          refreshing: model.refreshing
        })
      })
  }

  const linearConnect: MountAdapter = (context) => {
    const useActions = load<
      typeof import('../../../tasks/use-mobile-tasks-task-pagination-actions')
    >('use-mobile-tasks-task-pagination-actions.tsx').useMobileTasksTaskPaginationActions
    return mountModelHook(context, {
      useHook: (model) => useActions(model),
      fixture: {
        clientRef: { current: context.client },
        connState: 'connected',
        fetchGitHubItemsPage: async () => ({ items: [], failedCount: 0 }),
        githubCurrentPage: 0,
        githubPages: [[]],
        githubPaginationLoading: false,
        githubCountedTotalPages: null,
        linearApiKeyDraft: 'lin_api_key',
        linearConnectState: 'idle',
        loadGenerationRef: { current: 0 },
        loadLinearContext: async () => {},
        loadTasks: async () => {},
        selectedHostedRepos: [HOSTED_REPO],
        taskUiReady: true,
        tasksSupported: true,
        linearConnectError: '',
        linearConnected: false,
        provider: 'github',
        visibleProviders: ['github'],
        showLinearConnect: true
      },
      actions: ({ actions }) => ({ connect: () => actions().connectLinearAccount() }),
      state: (model) => ({
        state: model.linearConnectState,
        error: model.linearConnectError,
        connected: model.linearConnected,
        provider: model.provider,
        providers: model.visibleProviders
      })
    })
  }

  function taskCreate(provider: string) {
    return (context: Parameters<MountAdapter>[0]) =>
      mountModelHook(context, {
        useHook: (model) =>
          load<typeof import('../../../tasks/use-mobile-tasks-task-create-actions')>(
            'use-mobile-tasks-task-create-actions.tsx'
          ).useMobileTasksTaskCreateActions(model),
        fixture: {
          createBody: 'a body',
          createRepoId: REPO_ID,
          createTeamId: 'team-1',
          createTitle: 'A new task',
          creatingTask: false,
          hostedRepos: [HOSTED_REPO],
          linearTeams: [
            { id: 'team-1', workspaceId: 'linear-workspace', workspaceName: 'Workspace' }
          ],
          loadTasks: async () => {},
          provider,
          repoListReload: async () => [HOSTED_REPO],
          taskStateHydrated: true,
          taskUiReady: true,
          tasksSupported: true,
          actionItem: null,
          error: '',
          showCreateTask: true
        },
        actions: ({ actions }) => ({
          create: () => actions().createTask(),
          'issue-source': () =>
            actions().setGitHubIssueSourcePreference(mountFixture(HOSTED_REPO), 'upstream')
        }),
        state: (model) => ({
          item: model.actionItem,
          error: model.error,
          creating: model.creatingTask,
          composer: model.showCreateTask
        })
      })
  }

  return {
    'tasks.provider-load': providerLoad,
    'tasks.task-list-gitlab-todos': taskList('gitlab', { gitlabView: 'todos' }),
    'tasks.task-list-gitlab-items': taskList('gitlab', {}),
    'tasks.task-list-linear': taskList('linear', {}),
    'tasks.linear-connect': linearConnect,
    'tasks.task-create-github': taskCreate('github'),
    'tasks.task-create-gitlab': taskCreate('gitlab'),
    'tasks.task-create-linear': taskCreate('linear')
  }
}
